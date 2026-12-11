/**
 * TernaryVideo2 —— 三态视频 v2（1080p 档：数值帧 + 行级帧内预测 + 脏块）
 *
 * v1（486×270）证明 I/P 帧骨架；v2 针对 1080p 的两个真瓶颈：
 *   ① 帧太大（2,073,600 格），逐像素字符串数组装不下/太慢 → 帧用 Int16Array 存
 *      9-trit 数值（-9841..9841 恰好装下 RGB27 的全部 19,683 色）
 *   ② 每帧全量写池/全量重绘 → P 帧输出脏块列表，显示端只更新变化块
 *
 * 编码结构：
 *   · I 帧：逐行编码——本行与上一行完全相同 → "T"（copy above，帧内预测；I 行里 T 空闲无歧义）；
 *           否则 RLE 行（值/次数）或 raw 行
 *   · P 帧：16×16 块（1080p 下块号 8160 < 9841，9 trit 装得下）——
 *           未变块 skip、移动块 MV、其余块 RLE/raw
 *   · 码流：[kind][lenLo][lenHi][payload]，长度基数 9842
 *
 * 诚实边界：无损 RGB27；合成演示的压缩率偏高，真实视频会低不少。
 */

import { fromBalancedTernary, toBalancedTernary } from "./ternary.js";
import { rgbLevel } from "./tritRGB.js";

export const POOL_3_14 = 3 ** 14;
export const LEN_BASE = 9842;
export const MAX_RUN = 9841;
export const MAX_CELL = 9841;

export interface VideoSpec2 {
  w: number;
  h: number;
  fps: number;
  blockSize?: number;
  search?: number;
  keyInterval?: number;
}
export type ResolvedSpec2 = Required<VideoSpec2>;

export interface VideoSource2 {
  w: number;
  h: number;
  fps: number;
  count: number;
  render(t: number, out: Int16Array): void;
}

export interface FrameMeta2 {
  kind: "I" | "P";
  offset: number;
  length: number;
  dirty: number[];
  skipped: number;
  mv: number;
  rle: number;
  raw: number;
}

export interface EncodedVideo2 {
  spec: ResolvedSpec2;
  stream: string[];
  frames: FrameMeta2[];
  rawCells: number;
  streamCells: number;
  ratio: number;
  iFrames: number;
  pFrames: number;
  mvCount: number;
  seconds: number;
  cellsPerSecond: number;
  poolSeconds: number;
}

/* ---------- 9-trit 数值 ↔ 单元串 ---------- */

const CELL_LUT: string[] = [];
for (let v = -MAX_CELL; v <= MAX_CELL; v++) CELL_LUT.push(toBalancedTernary(v).padStart(9, "0"));

export function valueToCell(v: number): string {
  if (v < -MAX_CELL || v > MAX_CELL) throw new Error(`9-trit 值越界: ${v}`);
  return CELL_LUT[v + MAX_CELL];
}

export function cellToValue(c: string): number {
  return fromBalancedTernary(c);
}

const LEVEL_LUT: string[] = [];
for (let i = 0; i < 27; i++) LEVEL_LUT.push(toBalancedTernary(i - 13).padStart(3, "0"));

/** RGB(0..255) → 9-trit 数值（RRR GGG BBB） */
export function pixelValue(r: number, g: number, b: number): number {
  return fromBalancedTernary(
    LEVEL_LUT[rgbLevel(r) + 13] + LEVEL_LUT[rgbLevel(g) + 13] + LEVEL_LUT[rgbLevel(b) + 13],
  );
}

function resolveSpec(spec: VideoSpec2): ResolvedSpec2 {
  return {
    w: spec.w,
    h: spec.h,
    fps: spec.fps,
    blockSize: spec.blockSize ?? 16,
    search: spec.search ?? 6,
    keyInterval: Math.max(1, spec.keyInterval ?? 24),
  };
}

/* ---------- 行级 I 帧 ---------- */

function rowEquals(frame: Int16Array, y1: number, y2: number, w: number): boolean {
  const a = y1 * w, b = y2 * w;
  for (let x = 0; x < w; x++) if (frame[a + x] !== frame[b + x]) return false;
  return true;
}

function rleEncodeCells(cells: Int16Array): string[] {
  const out: string[] = [];
  let i = 0;
  while (i < cells.length) {
    const v = cells[i];
    let n = 1;
    while (i + n < cells.length && cells[i + n] === v && n < MAX_RUN) n++;
    out.push(valueToCell(v), toBalancedTernary(n));
    i += n;
  }
  return out;
}

export function encodeIFrame2(frame: Int16Array, spec: ResolvedSpec2): string[] {
  const payload: string[] = [];
  for (let y = 0; y < spec.h; y++) {
    if (y > 0 && rowEquals(frame, y, y - 1, spec.w)) {
      payload.push("T");
      continue;
    }
    const row = frame.subarray(y * spec.w, (y + 1) * spec.w);
    const rle = rleEncodeCells(row);
    if (rle.length < spec.w) {
      payload.push("1", ...rle);
    } else {
      payload.push("0");
      for (let x = 0; x < spec.w; x++) payload.push(valueToCell(row[x]));
    }
  }
  return payload;
}

export function decodeIFrame2(payload: string[], spec: ResolvedSpec2): Int16Array {
  const out = new Int16Array(spec.w * spec.h);
  let i = 0;
  for (let y = 0; y < spec.h; y++) {
    if (i >= payload.length) throw new Error(`I 帧行 ${y} 缺模式`);
    const mode = fromBalancedTernary(payload[i++]);
    if (mode === -1) {
      if (y === 0) throw new Error("首行不能 copy above");
      out.copyWithin(y * spec.w, (y - 1) * spec.w, y * spec.w);
    } else if (mode === 1) {
      let n = 0;
      while (n < spec.w) {
        if (i + 1 >= payload.length) throw new Error(`I 帧行 ${y} RLE 提前结束`);
        const v = cellToValue(payload[i++]);
        const c = fromBalancedTernary(payload[i++]);
        if (c <= 0) throw new Error(`I 帧行 ${y} 非法游程 ${c}`);
        for (let k = 0; k < c && n < spec.w; k++, n++) out[y * spec.w + n] = v;
      }
    } else if (mode === 0) {
      for (let x = 0; x < spec.w; x++) {
        if (i >= payload.length) throw new Error(`I 帧行 ${y} raw 提前结束`);
        out[y * spec.w + x] = cellToValue(payload[i++]);
      }
    } else {
      throw new Error(`I 帧行 ${y} 未知模式 ${mode}`);
    }
  }
  if (i !== payload.length) throw new Error(`I 帧 payload 有剩余 ${payload.length - i}`);
  return out;
}

/* ---------- 块级 P 帧 ---------- */

function blockEqualsAt(
  a: Int16Array, ax: number, ay: number,
  b: Int16Array, bx: number, by: number,
  w: number, bw: number, bh: number,
): boolean {
  for (let yy = 0; yy < bh; yy++) {
    const ai = (ay + yy) * w + ax;
    const bi = (by + yy) * w + bx;
    for (let xx = 0; xx < bw; xx++) if (a[ai + xx] !== b[bi + xx]) return false;
  }
  return true;
}

function gatherBlock(frame: Int16Array, w: number, x: number, y: number, bw: number, bh: number): Int16Array {
  const out = new Int16Array(bw * bh);
  for (let yy = 0; yy < bh; yy++) {
    const src = (y + yy) * w + x;
    out.set(frame.subarray(src, src + bw), yy * bw);
  }
  return out;
}

function copyBlock(
  src: Int16Array, sx: number, sy: number,
  dst: Int16Array, dx: number, dy: number,
  w: number, bw: number, bh: number,
): void {
  for (let yy = 0; yy < bh; yy++) {
    const si = (sy + yy) * w + sx;
    const di = (dy + yy) * w + dx;
    dst.set(src.subarray(si, si + bw), di);
  }
}

function findMotion(
  cur: Int16Array, ref: Int16Array, spec: ResolvedSpec2,
  x: number, y: number, bw: number, bh: number,
): { dx: number; dy: number } | null {
  const R = spec.search;
  let best: { dx: number; dy: number } | null = null;
  let bestCost = Infinity;
  for (let dy = -R; dy <= R; dy++) {
    for (let dx = -R; dx <= R; dx++) {
      if (dx === 0 && dy === 0) continue;
      const sx = x + dx, sy = y + dy;
      if (sx < 0 || sy < 0 || sx + bw > spec.w || sy + bh > spec.h) continue;
      if (blockEqualsAt(cur, x, y, ref, sx, sy, spec.w, bw, bh)) {
        const cost = Math.abs(dx) + Math.abs(dy);
        if (cost < bestCost) { bestCost = cost; best = { dx, dy }; }
      }
    }
  }
  return best;
}

function encodePFrame2(
  cur: Int16Array, ref: Int16Array, spec: ResolvedSpec2,
): { payload: string[]; dirty: number[]; skipped: number; mv: number; rle: number; raw: number } {
  const bs = spec.blockSize;
  const cols = Math.ceil(spec.w / bs);
  const rows = Math.ceil(spec.h / bs);
  if (cols * rows > MAX_CELL) throw new Error(`块数 ${cols * rows} 超过 9-trit 块号上限`);
  const payload: string[] = [];
  const dirty: number[] = [];
  let skipped = 0, mv = 0, rle = 0, raw = 0;

  for (let by = 0; by < rows; by++) {
    for (let bx = 0; bx < cols; bx++) {
      const x = bx * bs, y = by * bs;
      const bw = Math.min(bs, spec.w - x);
      const bh = Math.min(bs, spec.h - y);
      if (blockEqualsAt(cur, x, y, ref, x, y, spec.w, bw, bh)) { skipped++; continue; }

      const idx = by * cols + bx;
      const m = findMotion(cur, ref, spec, x, y, bw, bh);
      if (m) {
        payload.push(toBalancedTernary(idx), "T", toBalancedTernary(m.dx), toBalancedTernary(m.dy));
        dirty.push(idx);
        mv++;
        continue;
      }

      const block = gatherBlock(cur, spec.w, x, y, bw, bh);
      const enc = rleEncodeCells(block);
      if (enc.length < block.length) {
        payload.push(toBalancedTernary(idx), "1", ...enc);
        rle++;
      } else {
        payload.push(toBalancedTernary(idx), "0");
        for (let k = 0; k < block.length; k++) payload.push(valueToCell(block[k]));
        raw++;
      }
      dirty.push(idx);
    }
  }
  return { payload, dirty, skipped, mv, rle, raw };
}

function decodePFrame2(
  payload: string[], ref: Int16Array, spec: ResolvedSpec2,
): { frame: Int16Array; dirty: number[] } {
  const out = ref.slice();
  const bs = spec.blockSize;
  const cols = Math.ceil(spec.w / bs);
  const rows = Math.ceil(spec.h / bs);
  const dirty: number[] = [];
  let i = 0;

  while (i < payload.length) {
    const idx = fromBalancedTernary(payload[i++]);
    if (idx < 0 || idx >= cols * rows) throw new Error(`非法块号 ${idx}`);
    const mode = fromBalancedTernary(payload[i++]);
    const bx = idx % cols, by = Math.floor(idx / cols);
    const x = bx * bs, y = by * bs;
    const bw = Math.min(bs, spec.w - x);
    const bh = Math.min(bs, spec.h - y);

    if (mode === -1) {
      const dx = fromBalancedTernary(payload[i++]);
      const dy = fromBalancedTernary(payload[i++]);
      const sx = x + dx, sy = y + dy;
      if (sx < 0 || sy < 0 || sx + bw > spec.w || sy + bh > spec.h) {
        throw new Error(`运动矢量越界 (${dx},${dy}) @块 ${idx}`);
      }
      copyBlock(ref, sx, sy, out, x, y, spec.w, bw, bh);
    } else if (mode === 1) {
      let n = 0;
      while (n < bw * bh) {
        if (i + 1 >= payload.length) throw new Error(`块 ${idx} RLE 提前结束`);
        const v = cellToValue(payload[i++]);
        const c = fromBalancedTernary(payload[i++]);
        if (c <= 0) throw new Error(`块 ${idx} 非法游程 ${c}`);
        for (let k = 0; k < c && n < bw * bh; k++, n++) {
          out[(y + Math.floor(n / bw)) * spec.w + x + (n % bw)] = v;
        }
      }
    } else if (mode === 0) {
      for (let n = 0; n < bw * bh; n++) {
        if (i >= payload.length) throw new Error(`块 ${idx} raw 提前结束`);
        out[(y + Math.floor(n / bw)) * spec.w + x + (n % bw)] = cellToValue(payload[i++]);
      }
    } else {
      throw new Error(`未知块模式 ${mode} @块 ${idx}`);
    }
    dirty.push(idx);
  }
  return { frame: out, dirty };
}

/* ---------- 整段编码 / 解码 ---------- */

export function encodeVideo2(src: VideoSource2, opts: Partial<VideoSpec2> = {}): EncodedVideo2 {
  const spec = resolveSpec({ ...opts, w: src.w, h: src.h, fps: src.fps });
  const stream: string[] = [];
  const frames: FrameMeta2[] = [];
  let ref = new Int16Array(spec.w * spec.h);
  let cur = new Int16Array(spec.w * spec.h);
  let iFrames = 0, pFrames = 0, mvCount = 0;

  for (let t = 0; t < src.count; t++) {
    src.render(t, cur);
    const kind: "I" | "P" = t % spec.keyInterval === 0 || t === 0 ? "I" : "P";
    let payload: string[];
    let dirty: number[] = [];
    let skipped = 0, mv = 0, rle = 0, raw = 0;

    if (kind === "I") {
      payload = encodeIFrame2(cur, spec);
      iFrames++;
    } else {
      const enc = encodePFrame2(cur, ref, spec);
      payload = enc.payload;
      dirty = enc.dirty;
      skipped = enc.skipped;
      mv = enc.mv;
      rle = enc.rle;
      raw = enc.raw;
      mvCount += mv;
      pFrames++;
    }

    const offset = stream.length + 3;
    stream.push(
      kind === "I" ? "1" : "T",
      toBalancedTernary(payload.length % LEN_BASE),
      toBalancedTernary(Math.floor(payload.length / LEN_BASE)),
    );
    // 大帧 payload 不能一次 spread（真实视频 I 帧可达数十万格，会爆调用栈）
    const CHUNK = 8192;
    for (let i = 0; i < payload.length; i += CHUNK) {
      stream.push(...payload.slice(i, i + CHUNK));
    }
    frames.push({ kind, offset, length: payload.length, dirty, skipped, mv, rle, raw });

    // 交换参考/当前缓冲：下一帧 render 会覆盖旧参考
    const tmp = ref;
    ref = cur;
    cur = tmp;
  }

  const rawCells = src.count * spec.w * spec.h;
  const streamCells = stream.length;
  const seconds = src.count / spec.fps;
  const cellsPerSecond = streamCells / seconds;
  return {
    spec, stream, frames, rawCells, streamCells,
    ratio: rawCells / streamCells,
    iFrames, pFrames, mvCount,
    seconds, cellsPerSecond,
    poolSeconds: POOL_3_14 / cellsPerSecond,
  };
}

export class VideoDecoder2 {
  private pos = 0;
  private ref: Int16Array | null = null;
  private index = 0;
  /** 第一帧（I）结束位置——用于循环时跳过 I 帧重解码 */
  firstFrameEnd = 0;

  constructor(private stream: string[], private spec: ResolvedSpec2) {}

  reset(): void {
    this.pos = 0;
    this.ref = null;
    this.index = 0;
  }

  get frameIndex(): number { return this.index; }

  next(): { frame: Int16Array; kind: "I" | "P"; index: number; dirty: number[] } | null {
    if (this.pos >= this.stream.length) return null;
    if (this.pos + 3 > this.stream.length) throw new Error("码流头部不完整");
    const kindCell = fromBalancedTernary(this.stream[this.pos++]);
    const lenLo = fromBalancedTernary(this.stream[this.pos++]);
    const lenHi = fromBalancedTernary(this.stream[this.pos++]);
    const len = lenHi * LEN_BASE + lenLo;
    if (len < 0 || this.pos + len > this.stream.length) throw new Error("帧长度越界");
    const payload = this.stream.slice(this.pos, this.pos + len);
    this.pos += len;

    let frame: Int16Array;
    let dirty: number[] = [];
    if (kindCell === 1) {
      frame = decodeIFrame2(payload, this.spec);
      if (this.index === 0) this.firstFrameEnd = this.pos;
    } else if (kindCell === -1) {
      if (!this.ref) throw new Error("P 帧缺少参考帧");
      const r = decodePFrame2(payload, this.ref, this.spec);
      frame = r.frame;
      dirty = r.dirty;
    } else {
      throw new Error(`未知帧类型 ${kindCell}`);
    }
    this.ref = frame;
    return { frame, kind: kindCell === 1 ? "I" : "P", index: this.index++, dirty };
  }

  /** 循环播放：跳过 I 帧重解码，直接以缓存的关键帧为参考从第一 P 帧继续 */
  restartFromKey(key: Int16Array): boolean {
    if (this.firstFrameEnd <= 0) return false;
    this.ref = key.slice();
    this.pos = this.firstFrameEnd;
    this.index = 1;
    return true;
  }
}

/** 演示源：1920×1080 RGB27，27 段竖色带 + 弹跳圆 + 横向移动方块 */
export function demoSource1080(w = 1920, h = 1080, count = 24, fps = 24): VideoSource2 {
  const bandW = w / 27;
  const bands = new Int16Array(27);
  for (let b = 0; b < 27; b++) bands[b] = pixelValue(20 + b * 8, 40, 60 + (26 - b) * 6);
  const ball = pixelValue(255, 60, 60);
  const square = pixelValue(255, 220, 40);

  const side = Math.max(10, Math.floor(Math.min(w, h) / 10));
  const span = Math.max(1, w - side);
  const period = span * 2;
  const rad = Math.max(4, Math.floor(Math.min(w, h) / 12));

  return {
    w, h, fps, count,
    render(t: number, out: Int16Array): void {
      // 背景色带（按列填；逐行 RLE 友好）
      for (let y = 0; y < h; y++) {
        const base = y * w;
        for (let x = 0; x < w; x++) out[base + x] = bands[Math.min(26, Math.floor(x / bandW))];
      }
      // 弹跳圆
      const cx = Math.floor(w / 2 + (w / 3) * Math.sin((2 * Math.PI * t * 2) / count));
      const cy = Math.floor(h / 2 + (h / 3) * Math.cos((2 * Math.PI * t * 3) / count));
      const y0 = Math.max(0, cy - rad), y1 = Math.min(h - 1, cy + rad);
      for (let y = y0; y <= y1; y++) {
        const dy = y - cy;
        const half = Math.floor(Math.sqrt(rad * rad - dy * dy));
        const x0 = Math.max(0, cx - half), x1 = Math.min(w - 1, cx + half);
        out.fill(ball, y * w + x0, y * w + x1 + 1);
      }
      // 横向移动方块
      const u = (t * 12) % period;
      const sx = u <= span ? u : period - u;
      const sy = Math.floor(h / 4);
      for (let y = sy; y < Math.min(h, sy + side); y++) {
        out.fill(square, y * w + sx, y * w + Math.min(w, sx + side));
      }
    },
  };
}