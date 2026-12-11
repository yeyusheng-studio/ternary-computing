/**
 * TernaryVideo4 —— TCV4：TCV3 的预测/量化 + CACM87 自适应算术编码熵层
 *
 * 与 TCV3 的差别只有熵编码：
 *   TCV3：零游程 + 非零符号**三元 Huffman**（两遍：先收直方图，码表进头 171 格）
 *   TCV4：单遍**自适应算术编码**——零表头（头仅 8 格）、无最短码粒度下限、
 *         模型随内容自适应。事件字母表 27 = {RUN} ∪ {dq≠0 的 26 个值}（判定树）；
 *         游程长度走 KValue（k 判定树 + 余位逐位）。
 * 预测/量化完全复用 ternaryVideo3（buildFrame3：I 帧左/上空间预测、P 帧同位置时域、死区量化）。
 * 解码器与 TCV3 同构：next() 数值帧路径 + nextIntoCellsNum() 紧凑池零拷贝路径。
 */

import {
  buildFrame3, wrap27, chLut, packLut, MAX_RUN, LEN_BASE,
  V3FrameMeta, VideoDecoder3,
} from "./ternaryVideo3.js";
import type { VideoSource3 } from "./ternaryVideo3.js";
import { toBalancedTernary, fromBalancedTernary } from "./ternary.js";
import { BitACWriter, BitACReader, BinModel, makeKModels, encTree, decTree, encKValue, decKValue, bitsToCells, cellsToBits, bitsToBytes } from "./ternaryAC.js";

export const V4_MAGIC = "1T0T1T1T1";
export const V4_VERSION = 1;
export const V4_HEADER_CELLS = 8;

export interface EncodedVideo4 {
  w: number; h: number; fps: number; count: number; q: number; gop: number;
  stream: string[];
  headerCells: number;
  frames: V3FrameMeta[];
  cells: number;
  rawCells: number;
  ratio: number;
  seconds: number;
}

const V4_EVENTS = 27;   // 事件字母表：RUN(26) + dq∈[-13..-1]→0..12 + dq∈[1..13]→13..25

function cell(v: number): string { return toBalancedTernary(v).padStart(9, "0"); }

/** 一帧三通道 → 算术编码事件流（每通道独立模型组） */
function encodeFramePayload(qr: Int8Array, qg: Int8Array, qb: Int8Array): string[] {
  const w = new BitACWriter();
  const qs = [qr, qg, qb];
  for (const q of qs) {
    const val: BinModel[] = [];
    const { km, dm } = makeKModels();
    const n = q.length;
    let i = 0;
    while (i < n) {
      if (q[i] === 0) {
        let l = 1;
        while (i + l < n && q[i + l] === 0 && l < MAX_RUN) l++;
        encTree(w, val, V4_EVENTS - 1, V4_EVENTS);
        encKValue(w, km, dm, l - 1);
        i += l;
      } else {
        const dq = q[i];
        encTree(w, val, dq > 0 ? dq + 12 : dq + 13, V4_EVENTS);
        i++;
      }
    }
  }
  return bitsToCells(w.finish());
}

/** 算术编码事件流 → 一帧三通道（pred/set 由调用路径注入；三通道共用一条流） */
function decodeFramePayload(
  cells: string[],
  n: number,
  preds: ((i: number) => number)[],
  set: (ch: number, i: number, level: number) => void,
): void {
  const bits = cellsToBits(cells, cells.length * 99);   // 每 7 格一个 99 位 chunk，上限从宽
  const r = new BitACReader(bitsToBytes(bits));
  for (let ch = 0; ch < 3; ch++) {
    const val: BinModel[] = [];
    const { km, dm } = makeKModels();
    const pred = preds[ch];
    let i = 0;
    while (i < n) {
      const s = decTree(r, val, V4_EVENTS);
      if (s === V4_EVENTS - 1) {
        const run = decKValue(r, km, dm) + 1;
        for (let k = 0; k < run && i < n; k++, i++) set(ch, i, pred(i));
      } else {
        const dq = s > 12 ? s - 12 : s - 13;
        set(ch, i, pred(i) + dq);
        i++;
      }
    }
  }
}

/* ---------- 编码 ---------- */

export function encodeVideo4(src: VideoSource3, opts: { q?: number; gop?: number } = {}): EncodedVideo4 {
  const t0 = performance.now();
  const q = Math.max(1, Math.floor(opts.q ?? 1));
  const gop = Math.max(1, Math.floor(opts.gop ?? src.count));
  const n = src.w * src.h;

  const stream: string[] = [
    V4_MAGIC, cell(V4_VERSION), cell(src.w), cell(src.h), cell(src.fps),
    cell(src.count), cell(gop), cell(q),
  ];
  const frames: V3FrameMeta[] = [];
  const hD = [new Int32Array(27), new Int32Array(27), new Int32Array(27)];   // buildFrame3 兼容参数（collect=false 不用）
  let prev: { r: Int8Array; g: Int8Array; b: Int8Array } | null = null;

  for (let t = 0; t < src.count; t++) {
    const { qr, qg, qb, rec } = buildFrame3(src, t, gop, q, prev, hD, hD, false);
    prev = rec;
    const payload = encodeFramePayload(qr, qg, qb);
    const typeCell = t % gop === 0 ? cell(1) : cell(-1);
    const len = payload.length;
    const offset = stream.length;
    stream.push(typeCell, cell(len % LEN_BASE), cell(Math.floor(len / LEN_BASE)));
    for (const c of payload) stream.push(c);   // 百万级 payload 不能用 spread（爆调用栈）
    frames.push({ type: t % gop === 0 ? "I" : "P", offset, length: len });
  }

  const cells = stream.length;
  const rawCells = n * src.count;
  return {
    w: src.w, h: src.h, fps: src.fps, count: src.count, q, gop,
    stream, headerCells: V4_HEADER_CELLS, frames,
    cells, rawCells,
    ratio: rawCells / cells,
    seconds: src.count / src.fps,
  };
}

/* ---------- 解码 ---------- */

export class VideoDecoder4 {
  private pos: number;
  readonly w: number; readonly h: number; readonly fps: number;
  readonly count: number; readonly q: number; readonly gop: number;
  private index = 0;
  private prev: { r: Int8Array; g: Int8Array; b: Int8Array } | null = null;

  constructor(private stream: string[]) {
    if (stream.length < V4_HEADER_CELLS) throw new Error("TCV4 头不完整");
    if (stream[0] !== V4_MAGIC) throw new Error(`TCV4 magic 不符: ${stream[0]}`);
    const ver = fromBalancedTernary(stream[1]);
    if (ver !== V4_VERSION) throw new Error(`TCV4 版本不支持: ${ver}`);
    this.w = fromBalancedTernary(stream[2]);
    this.h = fromBalancedTernary(stream[3]);
    this.fps = fromBalancedTernary(stream[4]);
    this.count = fromBalancedTernary(stream[5]);
    this.gop = fromBalancedTernary(stream[6]);
    this.q = fromBalancedTernary(stream[7]);
    if (this.gop < 1) throw new Error("GOP 非法");
    this.pos = V4_HEADER_CELLS;
  }

  get frameIndex(): number { return this.index; }
  reset(): void { this.pos = V4_HEADER_CELLS; this.index = 0; this.prev = null; }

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

  /** 数值帧路径（验证/宿主参照） */
  next(): { frame: { r: Int8Array; g: Int8Array; b: Int8Array }; type: "I" | "P"; index: number } | null {
    const rec = this.readFrameRecord();
    if (!rec) return null;
    const n = this.w * this.h;
    const isI = rec.type === "I";
    const prev = this.prev;
    if (!isI && !prev) throw new Error("P 帧缺参考帧");
    const frame = { r: new Int8Array(n), g: new Int8Array(n), b: new Int8Array(n) };
    const keys = ["r", "g", "b"] as const;
    decodeFramePayload(
      rec.payload, n,
      [0, 1, 2].map((ch) =>
        isI
          ? (i: number) => (i % this.w > 0 ? frame[keys[ch]][i - 1] : (i >= this.w ? frame[keys[ch]][i - this.w] : 0))
          : (i: number) => prev![keys[ch]][i],
      ),
      (ch, i, level) => { frame[keys[ch]][i] = wrap27(level); },
    );
    this.prev = frame;
    return { frame, type: rec.type, index: this.index++ };
  }

  /** 紧凑池零拷贝路径（与 VideoDecoder3.nextIntoCellsNum 同形） */
  nextIntoCellsNum(
    readPrev: (i: number) => number,
    readCur: (i: number) => number,
    writeCur: (i: number, v: number) => void,
  ): { type: "I" | "P"; index: number } | null {
    const rec = this.readFrameRecord();
    if (!rec) return null;
    const n = this.w * this.h;
    const isI = rec.type === "I";
    const lut = chLut();
    const pack = packLut();
    const OFF = 9841;
    decodeFramePayload(
      rec.payload, n,
      [0, 1, 2].map((ch) => {
        const clut = lut[ch];
        return isI
          ? (i: number) => (i % this.w > 0 ? clut[readCur(i - 1) + OFF] : (i >= this.w ? clut[readCur(i - this.w) + OFF] : 0))
          : (i: number) => clut[readPrev(i) + OFF];
      }),
      (ch, i, level) => {
        const cur = readCur(i) + OFF;
        const rr = ch === 0 ? wrap27(level) : lut[0][cur];
        const gg = ch === 1 ? wrap27(level) : lut[1][cur];
        const bb = ch === 2 ? wrap27(level) : lut[2][cur];
        writeCur(i, pack[(rr + 13) * 729 + (gg + 13) * 27 + (bb + 13)]);
      },
    );
    return { type: rec.type, index: this.index++ };
  }
}

/** 按魔数选择解码器（TCV4 → 算术编码；其余 → TCV3/Huffman；面板与工具统一入口） */
export function createVideoDecoder(stream: string[]): VideoDecoder4 | VideoDecoder3 {
  if (stream[0] === V4_MAGIC) return new VideoDecoder4(stream);
  return new VideoDecoder3(stream);
}
