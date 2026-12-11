/**
 * TernaryVideo3 —— TCV3：三态整数视频码流（时域残差 + 零游程 + 三元 Huffman）
 *
 * 目标：40 dB 档。RGB27 相对 8-bit 原片本身约 39.1 dB，所以 Q=1 就是"能看/近原画"；
 * 真正的压缩来自：
 *   ① I 帧：左/上空间预测残差
 *   ② P 帧：同一位置时域预测残差（用已解码的前一帧，避免漂移）
 *   ③ 零游程：残差 97% 是 0 → 一个游程令牌代表几十个零
 *   ④ 非零残差：三进制 Huffman（27 符号，码字就是 trit 串）
 *
 * 关键教训：纯三元 Huffman 对"97% 零"只有 ~3×（最短码长 1 trit）；
 * 必须先把零做成游程，再对非零符号做 Huffman，才能接近熵。
 *
 * 码流格式：
 *   header（171 格）：magic/version/w/h/fps/count/gop/q/levels + 6×27 码长
 *   frame： [type][lenLo][lenHi][payload cells...]
 *   payload：每通道事件流——[tag=0][9-trit 游程] 或 [tag=1][Huffman trit 码]
 *   所有 trit 按 9 个/格打包；末格用 0 trit 补齐。
 */

import { fromBalancedTernary, toBalancedTernary } from "./ternary.js";
import { valueToCell } from "./ternaryVideo2.js";

export const V3_MAGIC = "1T0T1T0T1";
export const V3_VERSION = 1;
export const V3_LEVELS = 27;
export const MAX_RUN = 9841;
export const LEN_BASE = 9842;
/** 9 个参数格 + 6 张表 × 27 码长 */
export const V3_HEADER_CELLS = 9 + 6 * 27;

export type ChannelName = "r" | "g" | "b";

export interface LevelFrame {
  r: Int8Array;
  g: Int8Array;
  b: Int8Array;
}

export interface VideoSource3 {
  w: number;
  h: number;
  fps: number;
  count: number;
  frame(t: number): LevelFrame;
}

export interface VideoSpec3 {
  /** 量化步长，1 = RGB27 内无损；2 ≈ 30.8 dB */
  q?: number;
  /** I 帧间隔，默认整段一个 I */
  gop?: number;
}

export interface V3FrameMeta {
  type: "I" | "P";
  offset: number;
  length: number;
}

export interface EncodedVideo3 {
  w: number;
  h: number;
  fps: number;
  count: number;
  q: number;
  gop: number;
  levels: number;
  stream: string[];
  headerCells: number;
  frames: V3FrameMeta[];
  cells: number;
  rawCells: number;
  ratio: number;
  seconds: number;
  poolSeconds: number;
}

export const wrap27 = (d: number): number => {
  const x = ((d % 27) + 27) % 27;
  return x > 13 ? x - 27 : x;
};

export const quant = (d: number, q: number): number => {
  if (q <= 1) return d;
  // DPCM 需要死区：向零截断，避免 ±1 残差被量化成 ±2 后回到下一帧、把零游程打散
  return Math.trunc(d / q) * q;
};

function cell(v: number): string {
  return toBalancedTernary(v).padStart(9, "0");
}

/* ---------- 三进制 Huffman ---------- */

interface HNode {
  p: number;
  sym?: number;
  ch?: HNode[];
}

interface TrieNode {
  sym?: number;
  ch?: TrieNode[];
}

export interface Huffman {
  lengths: Int32Array;
  codes: number[][];
  trie: TrieNode;
}

function buildHuffman(hist: Int32Array): Huffman {
  if (hist.length !== V3_LEVELS) throw new Error("Huffman 直方图长度必须是 27");
  const nodes: HNode[] = [];
  for (let s = 0; s < V3_LEVELS; s++) nodes.push({ p: hist[s], sym: s });
  while (nodes.length > 1) {
    nodes.sort((a, b) => a.p - b.p || (a.sym ?? 99) - (b.sym ?? 99));
    const a = nodes.shift()!, b = nodes.shift()!, c = nodes.shift()!;
    nodes.push({ p: a.p + b.p + c.p, ch: [a, b, c] });
  }
  const lengths = new Int32Array(V3_LEVELS);
  const dfs = (n: HNode, depth: number): void => {
    if (n.sym !== undefined) lengths[n.sym] = depth;
    else for (const c of n.ch!) dfs(c, depth + 1);
  };
  dfs(nodes[0], 0);
  return huffmanFromLengths(lengths);
}

function huffmanFromLengths(lengths: Int32Array): Huffman {
  // Kraft 检查 + canonical 三进制码
  let kraft = 0;
  for (let s = 0; s < V3_LEVELS; s++) kraft += 3 ** -lengths[s];
  if (Math.abs(kraft - 1) > 1e-9) throw new Error(`码长不满足 Kraft: ${kraft}`);

  const order = Array.from({ length: V3_LEVELS }, (_, i) => i)
    .sort((a, b) => lengths[a] - lengths[b] || a - b);
  const codes: number[][] = new Array(V3_LEVELS);
  let code = 0;
  let prevLen = lengths[order[0]];
  for (const s of order) {
    const len = lengths[s];
    if (len > prevLen) code *= 3 ** (len - prevLen);
    if (code >= 3 ** len) throw new Error(`canonical 码溢出 @${s}`);
    const digits = new Array<number>(len);
    let c = code;
    for (let k = len - 1; k >= 0; k--) { digits[k] = c % 3; c = Math.floor(c / 3); }
    codes[s] = digits;
    code++;
    prevLen = len;
  }

  const root: TrieNode = {};
  for (let s = 0; s < V3_LEVELS; s++) {
    let node = root;
    for (const d of codes[s]) {
      node.ch ??= [];
      node = node.ch[d] ??= {};
    }
    node.sym = s;
  }
  return { lengths, codes, trie: root };
}

/* ---------- trit 打包 ---------- */

class TritWriter {
  private chars: string[] = [];
  pushDigit(d: number): void { this.chars.push(d === 0 ? "T" : d === 1 ? "0" : "1"); }
  pushCell(s: string): void { for (const c of s) this.chars.push(c); }
  cells(): string[] {
    const out: string[] = [];
    for (let i = 0; i < this.chars.length; i += 9) {
      out.push(this.chars.slice(i, i + 9).join("").padEnd(9, "0"));
    }
    return out;
  }
}

class TritReader {
  private chars: string;
  private pos = 0;
  constructor(cells: string[]) { this.chars = cells.join(""); }
  readDigit(): number {
    if (this.pos >= this.chars.length) throw new Error("trit 流提前结束");
    const c = this.chars[this.pos++];
    return c === "T" ? 0 : c === "0" ? 1 : 2;
  }
  readCell(): string {
    if (this.pos + 9 > this.chars.length) throw new Error("游程格越界");
    const s = this.chars.slice(this.pos, this.pos + 9);
    this.pos += 9;
    return s;
  }
}

/* ---------- 通道事件流 ---------- */

function encodeChannel(w: TritWriter, q: Int8Array, huff: Huffman): void {
  let i = 0;
  while (i < q.length) {
    if (q[i] === 0) {
      let n = 1;
      while (i + n < q.length && q[i + n] === 0 && n < MAX_RUN) n++;
      w.pushDigit(0);
      w.pushCell(valueToCell(n));
      i += n;
    } else {
      w.pushDigit(1);
      for (const d of huff.codes[q[i] + 13]) w.pushDigit(d);
      i++;
    }
  }
}

function decodeChannelAccess(
  r: TritReader,
  n: number,
  huff: Huffman,
  pred: (i: number) => number,
  set: (i: number, level: number) => void,
): void {
  let i = 0;
  while (i < n) {
    const tag = r.readDigit();
    if (tag === 0) {
      const run = fromBalancedTernary(r.readCell());
      if (run <= 0) throw new Error(`非法零游程 ${run}`);
      for (let k = 0; k < run && i < n; k++, i++) set(i, pred(i));
    } else if (tag === 1) {
      let node = huff.trie;
      while (node.sym === undefined) {
        const d = r.readDigit();
        const next = node.ch?.[d];
        if (!next) throw new Error("Huffman 码无对应分支");
        node = next;
      }
      set(i, pred(i) + (node.sym - 13));
      i++;
    } else {
      throw new Error(`非法事件 tag ${tag}`);
    }
  }
}

function decodeChannel(
  r: TritReader,
  n: number,
  huff: Huffman,
  pred: (i: number, out: Int8Array) => number,
): Int8Array {
  const out = new Int8Array(n);
  decodeChannelAccess(
    r, n, huff,
    (i) => pred(i, out),
    (i, level) => { out[i] = wrap27(level); },
  );
  return out;
}

/* ---------- 编码 ---------- */

/**
 * 预测 + 量化一帧。两遍编码都调用它：第一遍只收直方图，第二遍重新算出残差再写码流。
 * 不缓存所有帧的残差——长视频内存 O(1 帧)，代价是预测算两遍。
 */
export function buildFrame3(
  src: VideoSource3,
  t: number,
  gop: number,
  q: number,
  prev: LevelFrame | null,
  hI: Int32Array[],
  hP: Int32Array[],
  collect: boolean,
): { qr: Int8Array; qg: Int8Array; qb: Int8Array; rec: LevelFrame } {
  const n = src.w * src.h;
  const cur = src.frame(t);
  if (cur.r.length !== n || cur.g.length !== n || cur.b.length !== n) throw new Error(`第 ${t} 帧尺寸不符`);
  const isI = t % gop === 0;
  if (!isI && !prev) throw new Error(`第 ${t} 帧缺参考帧`);
  const rec: LevelFrame = { r: new Int8Array(n), g: new Int8Array(n), b: new Int8Array(n) };
  const qr = new Int8Array(n), qg = new Int8Array(n), qb = new Int8Array(n);
  const hist = isI ? hI : hP;
  const keys: ChannelName[] = ["r", "g", "b"];
  const qs = [qr, qg, qb];

  for (let c = 0; c < 3; c++) {
    const key = keys[c];
    const cq = qs[c];
    const h = hist[c];
    for (let i = 0; i < n; i++) {
      const p = isI
        ? (i % src.w > 0 ? rec[key][i - 1] : (i >= src.w ? rec[key][i - src.w] : 0))
        : prev![key][i];
      const d = wrap27(cur[key][i] - p);
      // 死区量化；夹在 ±13，避免 14 被 wrap 成 -13
      const dq = Math.max(-13, Math.min(13, quant(d, q)));
      cq[i] = dq;
      rec[key][i] = wrap27(p + dq);
      if (collect && dq !== 0) h[dq + 13]++;
    }
  }
  return { qr, qg, qb, rec };
}

export function encodeVideo3(src: VideoSource3, opts: VideoSpec3 = {}): EncodedVideo3 {
  const q = Math.max(1, Math.floor(opts.q ?? 1));
  const gop = Math.max(1, Math.floor(opts.gop ?? src.count));
  const n = src.w * src.h;

  // 第一遍：只收 I/P 的非零残差直方图（不保存帧）
  const hI = [new Int32Array(27), new Int32Array(27), new Int32Array(27)];
  const hP = [new Int32Array(27), new Int32Array(27), new Int32Array(27)];
  let prev: LevelFrame | null = null;
  for (let t = 0; t < src.count; t++) {
    prev = buildFrame3(src, t, gop, q, prev, hI, hP, true).rec;
  }

  // 第二遍：Huffman 表 + 重新预测并编码
  const huffsI = hI.map(buildHuffman);
  const huffsP = hP.map(buildHuffman);
  const header: string[] = [
    V3_MAGIC, cell(V3_VERSION), cell(src.w), cell(src.h), cell(src.fps),
    cell(src.count), cell(gop), cell(q), cell(V3_LEVELS),
  ];
  for (const huff of [...huffsI, ...huffsP]) {
    for (let s = 0; s < V3_LEVELS; s++) header.push(cell(huff.lengths[s]));
  }

  const stream: string[] = header.slice();
  const frames: V3FrameMeta[] = [];
  prev = null;
  for (let t = 0; t < src.count; t++) {
    const type: "I" | "P" = t % gop === 0 ? "I" : "P";
    const huffs = type === "I" ? huffsI : huffsP;
    const { qr, qg, qb, rec } = buildFrame3(src, t, gop, q, prev, hI, hP, false);
    prev = rec;
    const w = new TritWriter();
    encodeChannel(w, qr, huffs[0]);
    encodeChannel(w, qg, huffs[1]);
    encodeChannel(w, qb, huffs[2]);
    const payload = w.cells();
    const offset = stream.length + 3;
    stream.push(type === "I" ? "1" : "T", cell(payload.length % LEN_BASE), cell(Math.floor(payload.length / LEN_BASE)));
    for (let i = 0; i < payload.length; i += 8192) stream.push(...payload.slice(i, i + 8192));
    frames.push({ type, offset, length: payload.length });
  }

  const cells = stream.length;
  const rawCells = src.count * n;
  const seconds = src.count / src.fps;
  return {
    w: src.w, h: src.h, fps: src.fps, count: src.count, q, gop, levels: V3_LEVELS,
    stream, headerCells: V3_HEADER_CELLS, frames, cells, rawCells,
    ratio: rawCells / cells, seconds,
    poolSeconds: 3 ** 14 / (cells / seconds),
  };
}

/* ---------- 解码 ---------- */

export class VideoDecoder3 {
  private pos: number;
  private huffsI: Huffman[] = [];
  private huffsP: Huffman[] = [];
  readonly w: number;
  readonly h: number;
  readonly fps: number;
  readonly count: number;
  readonly q: number;
  private index = 0;
  private prev: LevelFrame | null = null;

  constructor(private stream: string[]) {
    if (stream.length < V3_HEADER_CELLS) throw new Error("TCV3 头不完整");
    if (stream[0] !== V3_MAGIC) throw new Error(`TCV3 magic 不符: ${stream[0]}`);
    const ver = fromBalancedTernary(stream[1]);
    if (ver !== V3_VERSION) throw new Error(`TCV3 版本不支持: ${ver}`);
    this.w = fromBalancedTernary(stream[2]);
    this.h = fromBalancedTernary(stream[3]);
    this.fps = fromBalancedTernary(stream[4]);
    this.count = fromBalancedTernary(stream[5]);
    const gop = fromBalancedTernary(stream[6]);
    this.q = fromBalancedTernary(stream[7]);
    const levels = fromBalancedTernary(stream[8]);
    if (levels !== V3_LEVELS) throw new Error(`色深模式不支持: ${levels}`);
    if (gop < 1) throw new Error("GOP 非法");
    this.pos = V3_HEADER_CELLS;
    let cursor = 9;
    const readTable = (): Huffman => {
      const lengths = new Int32Array(V3_LEVELS);
      for (let s = 0; s < V3_LEVELS; s++) lengths[s] = fromBalancedTernary(stream[cursor++]);
      return huffmanFromLengths(lengths);
    };
    for (let c = 0; c < 3; c++) this.huffsI.push(readTable());
    for (let c = 0; c < 3; c++) this.huffsP.push(readTable());
  }

  get frameIndex(): number { return this.index; }

  reset(): void { this.pos = V3_HEADER_CELLS; this.index = 0; this.prev = null; }

  private readFrameRecord(): { type: "I" | "P"; payload: string[] } | null {
    if (this.pos >= this.stream.length) return null;
    if (this.pos + 3 > this.stream.length) throw new Error("帧头不完整");
    const typeCell = this.stream[this.pos++];
    const lenLo = fromBalancedTernary(this.stream[this.pos++]);
    const lenHi = fromBalancedTernary(this.stream[this.pos++]);
    const len = lenLo + LEN_BASE * lenHi;
    if (len < 0 || this.pos + len > this.stream.length) throw new Error("帧长度越界");
    const payload = this.stream.slice(this.pos, this.pos + len);
    this.pos += len;
    const k = fromBalancedTernary(typeCell);
    if (k !== 1 && k !== -1) throw new Error(`未知帧类型 ${typeCell}`);
    return { type: k === 1 ? "I" : "P", payload };
  }

  next(): { frame: LevelFrame; type: "I" | "P"; index: number } | null {
    const rec = this.readFrameRecord();
    if (!rec) return null;
    const r = new TritReader(rec.payload);
    const n = this.w * this.h;
    const type = rec.type;
    if (type === "P" && !this.prev) throw new Error("P 帧缺参考帧");
    const huffs = type === "I" ? this.huffsI : this.huffsP;
    const prev = this.prev;

    const predI = (i: number, out: Int8Array): number =>
      i % this.w > 0 ? out[i - 1] : (i >= this.w ? out[i - this.w] : 0);

    const frame: LevelFrame = {
      r: decodeChannel(r, n, huffs[0], type === "I" ? predI : (i) => prev!.r[i]),
      g: decodeChannel(r, n, huffs[1], type === "I" ? predI : (i) => prev!.g[i]),
      b: decodeChannel(r, n, huffs[2], type === "I" ? predI : (i) => prev!.b[i]),
    };
    this.prev = frame;
    return { frame, type, index: this.index++ };
  }

  /**
   * 池内解码（字符串格）：前一帧从 readPrev 读（RGB27 格），当前帧写入 writeCur。
   * 调用方在 DISPLAY 双槽间交换 prev/cur 角色——解码直接写帧缓冲，零拷贝。
   * 不更新 next() 的数组路径状态；各路径不可混用（pos 共享）。
   */
  nextIntoCells(
    readPrev: (i: number) => string,
    readCur: (i: number) => string,
    writeCur: (i: number, cell: string) => void,
  ): { type: "I" | "P"; index: number } | null {
    const rec = this.readFrameRecord();
    if (!rec) return null;
    const r = new TritReader(rec.payload);
    const n = this.w * this.h;
    const isI = rec.type === "I";
    const huffs = isI ? this.huffsI : this.huffsP;
    // 调用者给的格串可能不足 9 trit（如空槽 fallback "0"）——按值规范化到 9 trit，
    // 与紧凑池 writeRawAt→readAt 的往返语义一致；9 trit 原样通过
    const norm9 = (cell: string): string =>
      cell.length === 9 ? cell : toBalancedTernary(fromBalancedTernary(cell)).padStart(9, "0");
    const levelOf = (cell: string, ch: number): number =>
      fromBalancedTernary(norm9(cell).slice(ch * 3, ch * 3 + 3));
    const pad3 = (l: number): string => toBalancedTernary(l).padStart(3, "0");

    for (let ch = 0; ch < 3; ch++) {
      const pred = isI
        ? (i: number) => (i % this.w > 0 ? levelOf(readCur(i - 1), ch) : (i >= this.w ? levelOf(readCur(i - this.w), ch) : 0))
        : (i: number) => levelOf(readPrev(i), ch);
      decodeChannelAccess(r, n, huffs[ch], pred, (i, level) => {
        const cur = norm9(readCur(i));
        writeCur(i, cur.slice(0, ch * 3) + pad3(wrap27(level)) + cur.slice(ch * 3 + 3));
      });
    }
    return { type: rec.type, index: this.index++ };
  }

  /**
   * 数值池内解码：前一帧/当前帧都是 RGB27 数值（-9841..9841），无字符串操作。
   * 配合 PackedTernaryMem 的 readValueAt/writeValueAt——紧凑表示下的快路径。
   */
  nextIntoCellsNum(
    readPrev: (i: number) => number,
    readCur: (i: number) => number,
    writeCur: (i: number, v: number) => void,
  ): { type: "I" | "P"; index: number } | null {
    const rec = this.readFrameRecord();
    if (!rec) return null;
    const r = new TritReader(rec.payload);
    const n = this.w * this.h;
    const isI = rec.type === "I";
    const huffs = isI ? this.huffsI : this.huffsP;
    const lut = chLut();
    const OFF = 9841;

    for (let ch = 0; ch < 3; ch++) {
      const clut = lut[ch];
      const pred = isI
        ? (i: number) => (i % this.w > 0 ? clut[readCur(i - 1) + OFF] : (i >= this.w ? clut[readCur(i - this.w) + OFF] : 0))
        : (i: number) => clut[readPrev(i) + OFF];
      const pack = packLut();
      decodeChannelAccess(r, n, huffs[ch], pred, (i, level) => {
        const cur = readCur(i) + OFF;
        const c0 = lut[0][cur], c1 = lut[1][cur], c2 = lut[2][cur];
        const rr = ch === 0 ? wrap27(level) : c0;
        const gg = ch === 1 ? wrap27(level) : c1;
        const bb = ch === 2 ? wrap27(level) : c2;
        writeCur(i, pack[(rr + 13) * 729 + (gg + 13) * 27 + (bb + 13)]);
      });
    }
    return { type: rec.type, index: this.index++ };
  }
}

const CH_LUT: Int8Array[] = [];
/** RGB27 数值 → 三通道平衡级 LUT（懒建，19,683×3） */
export function chLut(): Int8Array[] {
  if (!CH_LUT.length) {
    for (let c = 0; c < 3; c++) CH_LUT.push(new Int8Array(19683));
    for (let x = 0; x < 19683; x++) {
      const cell = valueToCell(x - 9841);
      CH_LUT[0][x] = fromBalancedTernary(cell.slice(0, 3));
      CH_LUT[1][x] = fromBalancedTernary(cell.slice(3, 6));
      CH_LUT[2][x] = fromBalancedTernary(cell.slice(6, 9));
    }
  }
  return CH_LUT;
}
function pad3(l: number): string { return toBalancedTernary(l).padStart(3, "0"); }

/** 三通道级 → RGB27 数值 LUT（懒建，19,683） */
const PACK_LUT = new Int16Array(19683);
let packLutReady = false;
export function packLut(): Int16Array {
  if (!packLutReady) {
    for (let r = -13; r <= 13; r++) {
      for (let g = -13; g <= 13; g++) {
        for (let b = -13; b <= 13; b++) {
          PACK_LUT[(r + 13) * 729 + (g + 13) * 27 + (b + 13)] =
            fromBalancedTernary(pad3(r) + pad3(g) + pad3(b));
        }
      }
    }
    packLutReady = true;
  }
  return PACK_LUT;
}

/** 把水平 RGB(0..255) 转成平衡级帧 */
export function rgbToLevelFrame(rgba: Uint8ClampedArray | number[], w: number, h: number): LevelFrame {
  const n = w * h;
  const r = new Int8Array(n), g = new Int8Array(n), b = new Int8Array(n);
  for (let p = 0; p < n; p++) {
    const o = p * 4;
    r[p] = Math.round((rgba[o] / 255) * 26) - 13;
    g[p] = Math.round((rgba[o + 1] / 255) * 26) - 13;
    b[p] = Math.round((rgba[o + 2] / 255) * 26) - 13;
  }
  return { r, g, b };
}

/** 平衡级帧 → RGBA（用于 PSNR/预览） */
export function levelFrameToRgba(frame: LevelFrame, w: number, h: number): Uint8ClampedArray {
  const n = w * h;
  const out = new Uint8ClampedArray(n * 4);
  for (let p = 0; p < n; p++) {
    const o = p * 4;
    out[o] = Math.round(((frame.r[p] + 13) * 255) / 26);
    out[o + 1] = Math.round(((frame.g[p] + 13) * 255) / 26);
    out[o + 2] = Math.round(((frame.b[p] + 13) * 255) / 26);
    out[o + 3] = 255;
  }
  return out;
}

/** 合成测试源：27 段竖色带 + 移动方块 + 弹跳圆（平衡级帧） */
export function demoSource3(w = 176, h = 256, count = 12, fps = 24): VideoSource3 {
  return {
    w, h, fps, count,
    frame(t: number): LevelFrame {
      const n = w * h;
      const r = new Int8Array(n), g = new Int8Array(n), b = new Int8Array(n);
      const bandW = w / 27;
      for (let y = 0; y < h; y++) {
        const base = y * w;
        for (let x = 0; x < w; x++) {
          const l = Math.min(26, Math.floor(x / bandW)) - 13;
          r[base + x] = l;
          g[base + x] = -5;
          b[base + x] = 5;
        }
      }
      const side = Math.max(6, Math.floor(Math.min(w, h) / 10));
      const span = Math.max(1, w - side);
      const u = (t * 3) % (span * 2);
      const sx = u <= span ? u : span * 2 - u;
      const sy = Math.floor(h / 4);
      for (let y = sy; y < Math.min(h, sy + side); y++) {
        for (let x = sx; x < Math.min(w, sx + side); x++) {
          r[y * w + x] = 13; g[y * w + x] = 10; b[y * w + x] = 2;
        }
      }
      const rad = Math.max(3, Math.floor(Math.min(w, h) / 12));
      const cx = Math.floor(w / 2 + (w / 3) * Math.sin((2 * Math.PI * t * 2) / count));
      const cy = Math.floor(h / 2 + (h / 3) * Math.cos((2 * Math.PI * t * 3) / count));
      for (let y = Math.max(0, cy - rad); y <= Math.min(h - 1, cy + rad); y++) {
        const dy = y - cy;
        const half = Math.floor(Math.sqrt(rad * rad - dy * dy));
        for (let x = Math.max(0, cx - half); x <= Math.min(w - 1, cx + half); x++) {
          r[y * w + x] = 13; g[y * w + x] = -5; b[y * w + x] = -5;
        }
      }
      return { r, g, b };
    },
  };
}