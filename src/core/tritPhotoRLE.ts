/**
 * TritPhotoRLE —— 三进制图片压缩（.tphoto-rle）
 *
 * 回答"三进制能不能上压缩"：能。压缩算法是通用信息论工具，与进制无关。
 * 本模块用最朴素的两招（对应 PNG 的 DEFLATE 思路）：
 *
 * 1. 按位平面 RLE（游程编码）
 *    - 像素 trit 流按"位平面"组织：第 k 个平面 = 所有像素的第 k 个 trit
 *    - 照片高位平面（RGB 高 2~3 位）大面积相同 → 游程很长
 *    - 低位平面（细节）游程短 → 不压缩反而膨胀，但整体被高位平面拉回
 * 2. 普通三进制长度编码（数字用 0/1/2，与 trit 值 T/0/1 区分）
 *
 * 与 PNG 的对应：
 *   - RLE ≈ LZ77 的"重复检测"（简单版）
 *   - 位平面 ≈ PNG 的 filter（预测相邻数据相关性）
 *   - 长度定长 4 trit ≈ Huffman 定长分组的雏形
 *
 * 格式（文本可读）：
 *   TPHOTO-RLE 1
 *   W <宽>
 *   H <高>
 *   <18 个位平面，每个：> [run数(4 trit 普通三进制)] [run: 长度(4) + 值(1)]...
 */

import { channelToTrits, tritsToChannel } from "./tritPhotoFile.js";

/** 每像素 trit 数 */
const PX_TRITS = 18;
/** run 长度字段的 trit 宽度（3^4=81，单 run 最大 80） */
const LEN_TRITS = 4;
const LEN_MAX = 3 ** LEN_TRITS - 1; // 80
/** 差分后差值范围 -255..255 所需 trit（3^6=729 ≥ 512） */
const DIFF_TRITS = 6;

/** 像素 → 差分像素（Sub filter：v - 左邻），首像素保持原值 */
export function toDiff(pixels: Array<{ r: number; g: number; b: number }>): Array<{ r: number; g: number; b: number }> {
  const out: Array<{ r: number; g: number; b: number }> = [{ ...pixels[0] }];
  for (let i = 1; i < pixels.length; i++) {
    out.push({
      r: pixels[i].r - pixels[i - 1].r,
      g: pixels[i].g - pixels[i - 1].g,
      b: pixels[i].b - pixels[i - 1].b,
    });
  }
  return out;
}

/** 差分像素 → 原像素（还原） */
export function fromDiff(diffs: Array<{ r: number; g: number; b: number }>): Array<{ r: number; g: number; b: number }> {
  const out: Array<{ r: number; g: number; b: number }> = [{ ...diffs[0] }];
  for (let i = 1; i < diffs.length; i++) {
    out.push({
      r: diffs[i].r + out[i - 1].r,
      g: diffs[i].g + out[i - 1].g,
      b: diffs[i].b + out[i - 1].b,
    });
  }
  return out;
}

/** 数字 → 定宽普通三进制串（0/1/2），0≤n≤3^w-1 */
export function toLenTrits(n: number, w: number = LEN_TRITS): string {
  if (n < 0 || n >= 3 ** w) throw new Error(`长度 ${n} 超出 ${w} trit 范围`);
  const digits: number[] = [];
  let v = n;
  for (let i = 0; i < w; i++) { digits.unshift(v % 3); v = Math.floor(v / 3); }
  return digits.join("");
}

/** 定宽普通三进制串 → 数字 */
export function fromLenTrits(s: string): number {
  let v = 0;
  for (const ch of s) { v = v * 3 + Number(ch); }
  return v;
}

/** 差分值 -255..255 → 6 trit 普通三进制（v+255 → 0..510） */
export function diffToTrits(v: number): string {
  return toLenTrits(v + 255, DIFF_TRITS);
}

/** 6 trit 普通三进制 → 差分值 */
export function diffFromTrits(s: string): number {
  return fromLenTrits(s) - 255;
}

/** 像素 trit 流 → 位平面（每平面 = 所有像素第 k 个 trit） */
function toPlanes(pixelTrits: string[], pxCount: number): string[] {
  const planes: string[] = [];
  for (let k = 0; k < PX_TRITS; k++) {
    let s = "";
    for (let i = 0; i < pxCount; i++) s += pixelTrits[i][k];
    planes.push(s);
  }
  return planes;
}

/** 单条 trit 序列 → RLE runs（长度定长 LEN_TRITS，值 1 trit） */
function rlePlane(seq: string): string {
  const runs: string[] = [];
  let i = 0;
  while (i < seq.length) {
    const v = seq[i];
    let len = 1;
    while (i + len < seq.length && seq[i + len] === v && len < LEN_MAX) len++;
    runs.push(toLenTrits(len) + v);
    i += len;
  }
  return runs.join("");
}

/**
 * 像素数组 → .tphoto-rle 文本
 * @param useDiff 是否启用差分预测（Sub filter，默认开，对应 PNG 的 filter）
 */
export function photoToRle(
  pixels: Array<{ r: number; g: number; b: number }>,
  width: number,
  height: number,
  useDiff: boolean = true,
): string {
  if (pixels.length !== width * height) throw new Error("像素数量不匹配");
  // 0. 差分（Sub filter：相邻像素差值，渐变→常量）
  const src = useDiff ? toDiff(pixels) : pixels;
  // 1. 每像素 → 18 trit 串
  const pixelTrits = src.map((px) => diffToTrits(px.r) + diffToTrits(px.g) + diffToTrits(px.b));
  // 2. 位平面
  const planes = toPlanes(pixelTrits, pixels.length);
  // 3. RLE
  const lines: string[] = [];
  lines.push(`TPHOTO-RLE 1`);
  lines.push(`W ${width}`);
  lines.push(`H ${height}`);
  lines.push(`P ${pixelTrits.length}`);
  lines.push(`F ${useDiff ? 1 : 0}`);
  for (const pl of planes) {
    const runs = rlePlane(pl);
    // run 数单独一行（十进制），数据行放 runs 串
    lines.push(`R ${Math.floor(runs.length / (LEN_TRITS + 1))}`);
    lines.push(runs);
  }
  return lines.join("\n");
}

/** .tphoto-rle 文本 → 像素数组 */
export function rleToPhoto(text: string): {
  pixels: Array<{ r: number; g: number; b: number }>;
  meta: { width: number; height: number; count: number };
} {
  const trimmed = text.trim();
  const lines = trimmed.split(/\r?\n/);
  const header = lines[0].trim().split(/\s+/);
  if (header[0] !== "TPHOTO-RLE") throw new Error("不是 .tphoto-rle 文件");
  if (Number(header[1]) !== 1) throw new Error("版本不支持");

  const wLine = lines.find((l) => l.trim().startsWith("W "))!;
  const hLine = lines.find((l) => l.trim().startsWith("H "))!;
  const pLine = lines.find((l) => l.trim().startsWith("P "))!;
  const fLine = lines.find((l) => l.trim().startsWith("F "));
  const width = Number(wLine.trim().slice(2));
  const height = Number(hLine.trim().slice(2));
  const pxCount = Number(pLine.trim().slice(2));
  const useDiff = fLine ? Number(fLine.trim().slice(2)) === 1 : true;

  // 数据区：跳过 TPHOTO-RLE/W/H/P/F 头，解析 R <n> + runs 行
  const dataStart = lines.findIndex((l) => l.trim().startsWith("R "));
  if (dataStart < 0) throw new Error("缺少 R 行");
  const dataLines = lines.slice(dataStart);

  // 解析 18 个位平面
  const planes: string[] = [];
  let di = 0;
  for (let k = 0; k < PX_TRITS; k++) {
    const runLine = dataLines[di]?.trim();
    if (!runLine || !runLine.startsWith("R ")) throw new Error(`缺少第 ${k} 平面 run 数`);
    const runCount = Number(runLine.slice(2).trim());
    di++;
    const runsStr = (dataLines[di] ?? "").replace(/[^012Tt]/g, "");
    di++;
    let seq = "";
    let pos = 0;
    for (let r = 0; r < runCount; r++) {
      const len = fromLenTrits(runsStr.slice(pos, pos + LEN_TRITS)); pos += LEN_TRITS;
      const v = runsStr[pos]; pos += 1;
      seq += v.repeat(len);
    }
    planes.push(seq);
  }
  if (planes[0].length < pxCount) throw new Error("数据不足");

  // 位平面 → 像素 trit 串
  const pixelTrits: string[] = [];
  for (let i = 0; i < pxCount; i++) {
    let s = "";
    for (let k = 0; k < PX_TRITS; k++) s += planes[k][i];
    pixelTrits.push(s);
  }

  // 解码像素（差分值）
  const diffs = pixelTrits.map((t) => ({
    r: diffFromTrits(t.slice(0, 6)),
    g: diffFromTrits(t.slice(6, 12)),
    b: diffFromTrits(t.slice(12, 18)),
  }));
  const pixels = useDiff ? fromDiff(diffs) : diffs;
  return { pixels, meta: { width, height, count: pxCount } };
}

/** 解析 .tphoto-rle 统计信息 */
export function inspectRle(text: string): { width: number; height: number; runs: number; rleChars: number; planes: number[] } {
  const trimmed = text.trim();
  const lines = trimmed.split(/\r?\n/);
  const header = lines[0].trim().split(/\s+/);
  if (header[0] !== "TPHOTO-RLE") throw new Error("不是 .tphoto-rle");
  const width = Number(lines.find((l) => l.startsWith("W "))!.slice(2));
  const height = Number(lines.find((l) => l.startsWith("H "))!.slice(2));
  const dataStart = lines.findIndex((l) => l.trim().startsWith("R "));
  if (dataStart < 0) throw new Error("缺少 R 行");
  const dataLines = lines.slice(dataStart);
  let totalRuns = 0;
  let rleChars = 0;
  const planes: number[] = [];
  for (let k = 0; k < PX_TRITS; k++) {
    const runLine = dataLines[k * 2]?.trim();
    if (!runLine || !runLine.startsWith("R ")) throw new Error("R 行缺失");
    const runCount = Number(runLine.slice(2).trim());
    planes.push(runCount);
    totalRuns += runCount;
    const runsStr = (dataLines[k * 2 + 1] ?? "").replace(/[^012Tt]/g, "");
    rleChars += runsStr.length;
  }
  return { width, height, runs: totalRuns, rleChars, planes };
}
