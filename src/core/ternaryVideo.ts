/**
 * TernaryVideo —— 三态视频编解码 v1（I/P 帧 + 跳过块 + 运动补偿 + RLE）
 *
 * 对照二进制视频（H.264/HEVC）的最小结构骨架：
 *   · I 帧 = 关键帧：空间压缩（这里用 RLE，二进制用 DCT+量化+熵编码）
 *   · P 帧 = 前向预测：只传"和上一帧不同"的 8×8 块
 *   · 跳过块 = 宏块 skip：整块没变就不传（二进制 P_Skip）
 *   · 运动矢量 = 块匹配：在上一帧里找同样的块，只传 (dx,dy)（二进制 MV）
 *   · 关键帧间隔 = GOP：定期插 I 帧，支持从 I 帧恢复
 *
 * 三态适配：
 *   · 一个像素 = 9 trit（RGB27）= 1 个池字，码流/参考帧/显示缓冲区同池
 *   · 所有令牌（块号/计数/dx/dy）都是 9-trit 平衡三进制值
 *   · 无损（不做 DCT 量化——RGB27 的 27 级本身就是量化结果）
 *
 * 码流格式（每帧）：
 *   [kind: 1=I / T=P][lenLo][lenHi][payload...]
 *   len = lenHi * 9842 + lenLo（9842 = 9-trit 非负上限 9841 + 1）
 *
 * I 帧 payload：RLE 对 [值][次数]..., 直到 w*h 像素。
 * P 帧 payload：块记录序列：
 *   [块号][0=raw][bw*bh 个值]
 *   [块号][1=rle][值][次数]...（直到块像素数）
 *   [块号][T=mv][dx][dy]（从参考帧同尺寸块复制）
 */
import { fromBalancedTernary, toBalancedTernary } from "./ternary.js";
import { pixelToTrits } from "./tritRGB.js";

/** 3^14 统一池容量（视频预算按这个池算） */
export const POOL_3_14 = 3 ** 14;
/** 9-trit 非负编码基数：0..9841 */
export const LEN_BASE = 9842;
/** 单次 RLE 游程上限（9 trit 能表示的最大正值） */
export const MAX_RUN = 9841;

export interface VideoSpec {
  w: number;
  h: number;
  fps: number;
  /** 块边长，默认 8 */
  blockSize?: number;
  /** 运动搜索半径，默认 6 */
  search?: number;
  /** I 帧间隔，默认 12 */
  keyInterval?: number;
}

export type ResolvedSpec = Required<VideoSpec>;

export interface VideoSource {
  w: number;
  h: number;
  fps: number;
  count: number;
  frame(t: number): string[];
}

export interface PStats {
  skipped: number;
  mv: number;
  rle: number;
  raw: number;
}

export interface FrameMeta {
  kind: "I" | "P";
  /** payload 在 stream 中的起始下标 */
  offset: number;
  /** payload 字数 */
  length: number;
  stats: PStats;
}

export interface EncodedVideo {
  spec: ResolvedSpec;
  stream: string[];
  frames: FrameMeta[];
  rawCells: number;
  streamCells: number;
  ratio: number;
  iFrames: number;
  pFrames: number;
  mvCount: number;
  seconds: number;
  cellsPerSecond: number;
  /** 3^14 池能装多少秒 */
  poolSeconds: number;
}

function resolveSpec(spec: VideoSpec): ResolvedSpec {
  return {
    w: spec.w,
    h: spec.h,
    fps: spec.fps,
    blockSize: spec.blockSize ?? 8,
    search: spec.search ?? 6,
    keyInterval: Math.max(1, spec.keyInterval ?? 12),
  };
}

/** 单元 RLE：值 + 9-trit 游程（超过 9841 自动切段） */
export function rleEncode(cells: string[]): string[] {
  const out: string[] = [];
  let i = 0;
  while (i < cells.length) {
    const v = cells[i];
    let n = 1;
    while (i + n < cells.length && cells[i + n] === v && n < MAX_RUN) n++;
    out.push(v, toBalancedTernary(n));
    i += n;
  }
  return out;
}

/** RLE 解码到指定像素数（用于整帧/块），返回消耗的 payload 字数 */
export function rleDecode(payload: string[], count: number): { cells: string[]; used: number } {
  const cells: string[] = [];
  let i = 0;
  while (cells.length < count) {
    if (i + 1 >= payload.length) throw new Error(`RLE 提前结束：已解 ${cells.length}/${count}`);
    const v = payload[i++];
    const n = fromBalancedTernary(payload[i++]);
    if (n <= 0) throw new Error(`非法 RLE 游程 ${n}`);
    for (let k = 0; k < n && cells.length < count; k++) cells.push(v);
  }
  return { cells, used: i };
}

function blockEqualsAt(
  a: string[], ax: number, ay: number,
  b: string[], bx: number, by: number,
  w: number, bw: number, bh: number,
): boolean {
  for (let yy = 0; yy < bh; yy++) {
    const ai = (ay + yy) * w + ax;
    const bi = (by + yy) * w + bx;
    for (let xx = 0; xx < bw; xx++) {
      if (a[ai + xx] !== b[bi + xx]) return false;
    }
  }
  return true;
}

function gatherBlock(frame: string[], w: number, x: number, y: number, bw: number, bh: number): string[] {
  const out: string[] = [];
  for (let yy = 0; yy < bh; yy++) {
    const base = (y + yy) * w + x;
    for (let xx = 0; xx < bw; xx++) out.push(frame[base + xx]);
  }
  return out;
}

function copyBlock(
  src: string[], sx: number, sy: number,
  dst: string[], dx: number, dy: number,
  w: number, bw: number, bh: number,
): void {
  for (let yy = 0; yy < bh; yy++) {
    const si = (sy + yy) * w + sx;
    const di = (dy + yy) * w + dx;
    for (let xx = 0; xx < bw; xx++) dst[di + xx] = src[si + xx];
  }
}

/** 在参考帧里找与当前块完全相同的块（整数像素运动补偿） */
function findMotion(
  cur: string[], ref: string[], spec: ResolvedSpec,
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

/** P 帧编码：跳过未变块 → 运动匹配 → 否则 intra（raw/RLE 择优） */
export function encodePFrame(
  cur: string[], ref: string[], rawSpec: VideoSpec,
): { payload: string[]; stats: PStats } {
  const spec = resolveSpec(rawSpec);
  const bs = spec.blockSize;
  const cols = Math.ceil(spec.w / bs);
  const rows = Math.ceil(spec.h / bs);
  const payload: string[] = [];
  const stats: PStats = { skipped: 0, mv: 0, rle: 0, raw: 0 };

  for (let by = 0; by < rows; by++) {
    for (let bx = 0; bx < cols; bx++) {
      const x = bx * bs, y = by * bs;
      const bw = Math.min(bs, spec.w - x);
      const bh = Math.min(bs, spec.h - y);
      if (blockEqualsAt(cur, x, y, ref, x, y, spec.w, bw, bh)) { stats.skipped++; continue; }

      const idx = by * cols + bx;
      const mv = findMotion(cur, ref, spec, x, y, bw, bh);
      if (mv) {
        payload.push(toBalancedTernary(idx), "T", toBalancedTernary(mv.dx), toBalancedTernary(mv.dy));
        stats.mv++;
        continue;
      }

      const block = gatherBlock(cur, spec.w, x, y, bw, bh);
      const rle = rleEncode(block);
      if (rle.length < block.length) {
        payload.push(toBalancedTernary(idx), "1", ...rle);
        stats.rle++;
      } else {
        payload.push(toBalancedTernary(idx), "0", ...block);
        stats.raw++;
      }
    }
  }
  return { payload, stats };
}

/** P 帧解码：参考帧复制 → 逐块应用 skip/mv/rle/raw */
export function decodePFrame(payload: string[], ref: string[], rawSpec: VideoSpec): string[] {
  const spec = resolveSpec(rawSpec);
  const out = ref.slice();
  const bs = spec.blockSize;
  const cols = Math.ceil(spec.w / bs);
  const rows = Math.ceil(spec.h / bs);
  let i = 0;

  while (i < payload.length) {
    const idx = fromBalancedTernary(payload[i++]);
    if (idx < 0 || idx >= cols * rows) throw new Error(`非法块号 ${idx}`);
    const mode = payload[i++];
    const bx = idx % cols, by = Math.floor(idx / cols);
    const x = bx * bs, y = by * bs;
    const bw = Math.min(bs, spec.w - x);
    const bh = Math.min(bs, spec.h - y);

    if (mode === "T") {
      const dx = fromBalancedTernary(payload[i++]);
      const dy = fromBalancedTernary(payload[i++]);
      const sx = x + dx, sy = y + dy;
      if (sx < 0 || sy < 0 || sx + bw > spec.w || sy + bh > spec.h) {
        throw new Error(`运动矢量越界 (${dx},${dy}) @块 ${idx}`);
      }
      copyBlock(ref, sx, sy, out, x, y, spec.w, bw, bh);
    } else if (mode === "1") {
      let n = 0;
      while (n < bw * bh) {
        if (i + 1 >= payload.length) throw new Error(`块 ${idx} RLE 提前结束`);
        const v = payload[i++];
        const c = fromBalancedTernary(payload[i++]);
        if (c <= 0) throw new Error(`块 ${idx} 非法游程 ${c}`);
        for (let k = 0; k < c && n < bw * bh; k++, n++) {
          out[(y + Math.floor(n / bw)) * spec.w + x + (n % bw)] = v;
        }
      }
    } else if (mode === "0") {
      for (let n = 0; n < bw * bh; n++) {
        if (i >= payload.length) throw new Error(`块 ${idx} raw 提前结束`);
        out[(y + Math.floor(n / bw)) * spec.w + x + (n % bw)] = payload[i++];
      }
    } else {
      throw new Error(`未知块模式 ${mode} @块 ${idx}`);
    }
  }
  return out;
}

/** 编码整段视频；逐帧生成，只保留上一帧作参考（内存 O(1 帧)） */
export function encodeVideo(src: VideoSource, opts: Partial<VideoSpec> = {}): EncodedVideo {
  const spec = resolveSpec({ ...opts, w: src.w, h: src.h, fps: src.fps });
  const stream: string[] = [];
  const frames: FrameMeta[] = [];
  let ref: string[] | null = null;
  let mvCount = 0;
  let iFrames = 0, pFrames = 0;

  for (let t = 0; t < src.count; t++) {
    const frame = src.frame(t);
    if (frame.length !== spec.w * spec.h) throw new Error(`第 ${t} 帧尺寸不符`);
    const kind: "I" | "P" = t % spec.keyInterval === 0 || !ref ? "I" : "P";
    let payload: string[];
    let stats: PStats = { skipped: 0, mv: 0, rle: 0, raw: 0 };

    if (kind === "I") {
      payload = rleEncode(frame);
      iFrames++;
    } else {
      const enc = encodePFrame(frame, ref!, spec);
      payload = enc.payload;
      stats = enc.stats;
      mvCount += stats.mv;
      pFrames++;
    }

    const offset = stream.length + 3;
    stream.push(
      kind === "I" ? "1" : "T",
      toBalancedTernary(payload.length % LEN_BASE),
      toBalancedTernary(Math.floor(payload.length / LEN_BASE)),
      ...payload,
    );
    frames.push({ kind, offset, length: payload.length, stats });
    ref = frame;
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

/** 顺序解码器：从码流第一帧开始，逐帧返回（I 帧可独立解码） */
export class VideoDecoder {
  private pos = 0;
  private ref: string[] | null = null;
  private index = 0;

  constructor(private stream: string[], private spec: ResolvedSpec) {}

  reset(): void { this.pos = 0; this.ref = null; this.index = 0; }

  get frameIndex(): number { return this.index; }

  next(): { frame: string[]; kind: "I" | "P"; index: number } | null {
    if (this.pos >= this.stream.length) return null;
    if (this.pos + 3 > this.stream.length) throw new Error("码流头部不完整");
    const kindCell = this.stream[this.pos++];
    const lenLo = fromBalancedTernary(this.stream[this.pos++]);
    const lenHi = fromBalancedTernary(this.stream[this.pos++]);
    const len = lenHi * LEN_BASE + lenLo;
    if (len < 0 || this.pos + len > this.stream.length) throw new Error("帧长度越界");
    const payload = this.stream.slice(this.pos, this.pos + len);
    this.pos += len;

    let frame: string[];
    if (kindCell === "1") {
      frame = rleDecode(payload, this.spec.w * this.spec.h).cells;
    } else if (kindCell === "T") {
      if (!this.ref) throw new Error("P 帧缺少参考帧");
      frame = decodePFrame(payload, this.ref, this.spec);
    } else {
      throw new Error(`未知帧类型 ${kindCell}`);
    }
    this.ref = frame;
    return { frame, kind: kindCell === "1" ? "I" : "P", index: this.index++ };
  }
}

/** 把码流写进统一池，返回结束位置（便于验证"码流驻池"） */
export function writeStreamToPool(
  pool: { raw: { writeRawAt(i: number, v: string): void } },
  at: number,
  stream: string[],
): number {
  for (let i = 0; i < stream.length; i++) pool.raw.writeRawAt(at + i, stream[i]);
  return at + stream.length;
}

/** 从池中读回码流 */
export function readStreamFromPool(
  pool: { raw: { readAt(i: number): string | null } },
  at: number,
  length: number,
): string[] {
  const out: string[] = [];
  for (let i = 0; i < length; i++) {
    const v = pool.raw.readAt(at + i);
    if (v === null) throw new Error(`池中码流缺格 @${at + i}`);
    out.push(v);
  }
  return out;
}

/**
 * 演示视频源：27 段竖向色带背景 + 弹跳圆 + 横向移动方块的循环动画。
 * 颜色/位置都是整数，块匹配能命中真实位移——用来展示运动矢量。
 */
export function makeDemoFrame(w: number, h: number, t: number, count: number): string[] {
  const out = new Array<string>(w * h);
  const bandW = w / 27;
  const bands: string[] = [];
  for (let b = 0; b < 27; b++) {
    bands.push(pixelToTrits(20 + b * 8, 40, 60 + (26 - b) * 6));
  }

  const side = Math.max(10, Math.floor(Math.min(w, h) / 10));
  const span = Math.max(1, w - side);
  const period = span * 2;
  const u = (t * 3) % period;
  const sx = u <= span ? u : period - u;
  const sy = Math.floor(h / 4);

  const rad = Math.max(4, Math.floor(Math.min(w, h) / 12));
  const cx = Math.floor(w / 2 + (w / 3) * Math.sin((2 * Math.PI * t * 2) / count));
  const cy = Math.floor(h / 2 + (h / 3) * Math.cos((2 * Math.PI * t * 3) / count));

  const ball = pixelToTrits(255, 60, 60);
  const square = pixelToTrits(255, 220, 40);

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const b = Math.min(26, Math.floor(x / bandW));
      let c = bands[b];
      const dx = x - cx, dy = y - cy;
      if (dx * dx + dy * dy <= rad * rad) c = ball;
      if (x >= sx && x < sx + side && y >= sy && y < sy + side) c = square;
      out[y * w + x] = c;
    }
  }
  return out;
}

export function demoSource(w: number, h: number, count: number, fps: number): VideoSource {
  return {
    w, h, fps, count,
    frame: (t: number) => makeDemoFrame(w, h, t, count),
  };
}