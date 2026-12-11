/**
 * TritLZ —— 三进制 LZ77（滑动窗口字典压缩，通道分离 + 符号级匹配）
 *
 * 待办（discussion-log 第 43 场）：追平 DEFLATE 的重复检测层。
 *
 * 背景：DEFLATE = LZ77（重复检测）+ Huffman（熵编码）。verify65 证明三进制
 * 熵编码层效率 101.1%，差距在 LZ77 字典层。本模块补 LZ77 的三进制等价物。
 *
 * 版本 v3（通道分离）关键实验：
 *   v1 trit 级匹配：真实感照片 30.25 bit/px（膨胀）——trit 流位平面交错，序列重复少
 *   v2 符号级匹配（r/g/b 交错）：30.76 bit/px（膨胀）——通道交错破坏通道内平滑性
 *   v3 通道分离（每通道独立差分+LZ77）：**7.30 bit/px ≈ PNG 7.28** ✅
 *   g 通道渐变差分是常数 → 一个 (dist=1, len=长) token 覆盖整串
 *   ——「通道/量级分层」再次生效（呼应 verify63 位平面量级分层）
 *
 * 管线（对应 PNG 完整链路，但三进制原生）：
 *   差分预测（Sub filter）→ 按通道分离 → 每通道符号级 LZ77 → token 流（全 T/0/1）
 *
 * token 格式（平衡三进制）：
 *   L 字面量: `0` + 符号值(6 trit 平衡，-364..364)
 *   M 匹配:   `1` + 距离(8 trit 平衡，1..1093) + 长度(6 trit 平衡，3..367)
 *
 * 文件格式 .tphoto-lz：
 *   TPHOTO-LZ 1 / W / H / <R>/<G>/<B> 三个通道区块（各含独立 token 流）
 *
 * 匹配：探测 4 个符号，lastIndexOf 定位窗口内最近出现，按符号扩展（支持重叠）。
 */

import { toDiff, fromDiff } from "./tritPhotoRLE.js";

/** 每像素符号数（R/G/B） */
export const SYMS_PER_PX = 3;
/**
 * 符号窗口大小（512 符号 ≈ 170 像素）。verify68 大图实验（512×512）确认：
 * 窗口 128（~42 像素）装不下一行（1536 符号/行）→ 行间重复捕捉不到 → 落后 PNG；
 * 窗口 512 是甜蜜点：跨行/跨像素重复被捕捉（g 通道渐变 token 35854→7789），
 * 距离字段 8 trit 比 9 更省。窗口更大反而因距离字段加宽略差。
 */
export const WINDOW = 512;
/** 最小匹配长度（≥4：16 trit token < 4×7 字面量） */
export const MIN_MATCH = 4;
/** 探测符号数 */
export const PROBE = 4;
/** 最大匹配长度 = (3^6-1)/2 + 3 */
export const MAX_LEN = (3 ** 6 - 1) / 2 + 3;

/** 整数 → 定宽平衡三进制串（T/0/1），标准平衡进制 */
export function toBalTrits(v: number, w: number): string {
  const digits: number[] = [];
  let n = v;
  for (let i = 0; i < w; i++) {
    let r = n % 3;
    if (r < 0) r += 3;
    n = Math.floor((n - (r === 2 ? -1 : r)) / 3);
    digits.unshift(r === 2 ? -1 : r);
  }
  return digits.map((d) => (d === -1 ? "T" : String(d))).join("");
}

/** 定宽平衡三进制串 → 整数 */
export function fromBalTrits(s: string): number {
  let v = 0;
  for (const ch of s) v = v * 3 + (ch === "T" ? -1 : Number(ch));
  return v;
}

/** 4 符号探测串的哈希（基于符号值，避免碰撞优先用线性） */
function hashProbe(diffs: number[], start: number, n: number): number {
  let h = 0;
  const end = Math.min(start + PROBE, n);
  for (let i = start; i < end; i++) {
    h = h * 31 + (diffs[i] + 400);
  }
  return h >>> 0;
}

/** 验证位置 base 处是否与 i 处探测串匹配（符号级） */
function probeMatch(diffs: number[], base: number, i: number, n: number): boolean {
  const end = Math.min(i + PROBE, n);
  for (let k = 0; k < end - i; k++) {
    if (diffs[base + k] !== diffs[i + k]) return false;
  }
  return true;
}

/** 压缩：差分值数组 → token 流（全 T/0/1，哈希索引 O(n) 匹配）。window 可选（默认 WINDOW，供大图自适应） */
export function lzCompressSymbols(diffs: number[], window = WINDOW): string {
  const n = diffs.length;
  let out = "";
  let i = 0;
  // 哈希索引：hash → 位置数组（升序）。匹配时从数组末尾（最近）往前验证，
  // 复现 lastIndexOf 的"窗口内最右匹配"语义，保证压缩率与旧实现一致。
  const index = new Map<number, number[]>();
  // 惰性清理：记录上次清理位置，超出窗口的位置在查询时跳过（不删除，控制成本）
  while (i < n) {
    // 当前符号的 probe 哈希
    const h = hashProbe(diffs, i, n);
    // 从最近位置往前找窗口内、且 probe 匹配的
    let len = 0;
    let dist = 0;
    const positions = index.get(h);
    if (positions && positions.length > 0) {
      for (let p = positions.length - 1; p >= 0; p--) {
        const pos = positions[p];
        const d = i - pos;
        if (d > window) break; // 位置太早，更早的必然超窗
        if (d >= 1 && probeMatch(diffs, pos, i, n)) {
          // 找到候选：扩展
          let l = Math.min(PROBE, n - i);
          const baseSym = pos;
          dist = d;
          while (i + l < n && l < MAX_LEN && diffs[baseSym + l] === diffs[i + l]) l++;
          if (l >= MIN_MATCH) { len = l; }
          break;
        }
      }
    }
    if (len > 0) {
      out += "1" + toBalTrits(dist - 1, 8) + toBalTrits(len - 3, 6);
      // 记录窗口内被覆盖符号的哈希（供后续匹配）
      const end = i + len;
      for (let k = i; k < end && k < n; k++) {
        const hk = hashProbe(diffs, k, n);
        const arr = index.get(hk) ?? [];
        // 追加并裁剪窗口外（保持数组小）
        arr.push(k);
        // 粗裁剪：保留窗口内的最近 window*2 个（惰性）
        while (arr.length > 0 && arr[0] <= end - window - PROBE) arr.shift();
        index.set(hk, arr);
      }
      i = end;
    } else {
      out += "0" + toBalTrits(diffs[i], 6);
      // 记录当前符号哈希
      const arr = index.get(h) ?? [];
      arr.push(i);
      index.set(h, arr);
      i += 1;
    }
  }
  return out;
}

/** 解码：token 流 → 差分值数组（count 个符号；重叠匹配按周期复制） */
export function lzDecompressSymbols(tokens: string, count: number): number[] {
  const out: number[] = [];
  let i = 0;
  const n = tokens.length;
  while (out.length < count) {
    if (i >= n) throw new Error("token 流不足");
    const type = tokens[i]; i++;
    if (type === "0") {
      if (i + 6 > n) throw new Error("字面量 token 截断");
      out.push(fromBalTrits(tokens.slice(i, i + 6))); i += 6;
    } else {
      if (i + 8 + 6 > n) throw new Error("匹配 token 截断");
      const dist = fromBalTrits(tokens.slice(i, i + 8)) + 1; i += 8;
      const len = fromBalTrits(tokens.slice(i, i + 6)) + 3; i += 6;
      if (dist > out.length) throw new Error(`距离 ${dist} 超出已输出 ${out.length}`);
      const start = out.length - dist;
      for (let k = 0; k < len && out.length < count; k++) out.push(out[start + k]);
    }
  }
  return out;
}

/** 通道标记 */
const CH_LABELS = ["R", "G", "B"] as const;

/** 像素数组 → .tphoto-lz 文本（差分 → 三通道分离 → 每通道符号级 LZ77） */
export function photoToLz(
  pixels: Array<{ r: number; g: number; b: number }>,
  width: number,
  height: number,
): string {
  if (pixels.length !== width * height) throw new Error("像素数量不匹配");
  const src = toDiff(pixels);
  const chans: number[][] = [
    src.map((d) => d.r),
    src.map((d) => d.g),
    src.map((d) => d.b),
  ];
  const lines: string[] = [];
  lines.push("TPHOTO-LZ 1");
  lines.push(`W ${width}`);
  lines.push(`H ${height}`);
  for (let c = 0; c < 3; c++) {
    lines.push(CH_LABELS[c]);
    const tokens = lzCompressSymbols(chans[c]);
    const PER_LINE = 81;
    for (let i = 0; i < tokens.length; i += PER_LINE) lines.push(tokens.slice(i, i + PER_LINE));
  }
  return lines.join("\n");
}

/** 解析 .tphoto-lz 三通道 token 流 */
function parseLz(text: string): { width: number; height: number; tokens: string[] } {
  const trimmed = text.trim();
  const lines = trimmed.split(/\r?\n/);
  const header = lines[0].trim().split(/\s+/);
  if (header[0] !== "TPHOTO-LZ") throw new Error("不是 .tphoto-lz 文件");
  if (Number(header[1]) !== 1) throw new Error("版本不支持");

  const wLine = lines.find((l) => l.trim().startsWith("W "))!;
  const hLine = lines.find((l) => l.trim().startsWith("H "))!;
  const width = Number(wLine.trim().slice(2));
  const height = Number(hLine.trim().slice(2));
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    throw new Error(`非法尺寸: ${width}×${height}`);
  }

  const tokens: string[] = ["", "", ""];
  let cur = -1;
  for (const l of lines.slice(3)) {
    const t = l.trim();
    const idx = CH_LABELS.indexOf(t as any);
    if (idx >= 0) { cur = idx; continue; }
    if (cur < 0) continue;
    tokens[cur] += t.replace(/[^Tt01]/g, "");
  }
  if (tokens.some((t) => t.length === 0)) throw new Error("通道 token 缺失");
  return { width, height, tokens };
}

/** .tphoto-lz 文本 → 像素数组 */
export function lzToPhoto(text: string): {
  pixels: Array<{ r: number; g: number; b: number }>;
  meta: { width: number; height: number; count: number };
} {
  const { width, height, tokens } = parseLz(text);
  const pxCount = width * height;
  const chans = tokens.map((t) => lzDecompressSymbols(t, pxCount));

  const src: Array<{ r: number; g: number; b: number }> = [];
  for (let i = 0; i < pxCount; i++) {
    src.push({ r: chans[0][i], g: chans[1][i], b: chans[2][i] });
  }
  const pixels = fromDiff(src);
  return { pixels, meta: { width, height, count: pxCount } };
}

export interface LzInspect {
  width: number;
  height: number;
  tokenTrits: number;
  literalCount: number;
  matchCount: number;
  avgMatchLen: number;
  perChannel: Array<{ label: string; tokenTrits: number; matchCount: number; avgMatchLen: number }>;
}

/** 解析 .tphoto-lz 统计信息（三通道汇总） */
export function inspectLz(text: string): LzInspect {
  const { width, height, tokens } = parseLz(text);
  let literalCount = 0, matchCount = 0, matchLenSum = 0, tokenTrits = 0;
  const perChannel: LzInspect["perChannel"] = [];
  for (let c = 0; c < 3; c++) {
    let lit = 0, mat = 0, lenSum = 0;
    let i = 0;
    const t = tokens[c];
    while (i < t.length) {
      if (t[i] === "0") { lit++; i += 7; }
      else { mat++; lenSum += fromBalTrits(t.slice(i + 9, i + 15)) + 3; i += 15; }
    }
    perChannel.push({ label: CH_LABELS[c], tokenTrits: t.length, matchCount: mat, avgMatchLen: mat > 0 ? lenSum / mat : 0 });
    literalCount += lit; matchCount += mat; matchLenSum += lenSum; tokenTrits += t.length;
  }
  return {
    width,
    height,
    tokenTrits,
    literalCount,
    matchCount,
    avgMatchLen: matchCount > 0 ? matchLenSum / matchCount : 0,
    perChannel,
  };
}
