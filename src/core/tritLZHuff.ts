/**
 * TritLZHuff —— LZ77 token 级三叉 Huffman（DEFLATE 两层结构的完整三进制版）
 *
 * 待办（discussion-log 第 44 场）：token 级三叉 Huffman，对应 DEFLATE 两层完整结构。
 *
 * DEFLATE = LZ77（重复检测）+ Huffman（熵编码）。verify66 已证明三进制 LZ77
 * 打包 7.30 bit/px = PNG 7.28（1.00×），且未做熵编码层。本模块补上：对 LZ77
 * token 流的三个字段（字面量值 / 距离 / 长度）各建一棵三叉 Huffman。
 *
 * 为什么三个字段分开编码：
 * - 字面量值：差分后小值偏多（分布偏斜）
 * - 距离：通道分离后 dist=1（相邻复制）极常见
 * - 长度：短匹配多
 * 三个分布都强烈偏斜 → 每棵三叉 Huffman 都能压。类型位（0/1，1 trit/token）
 * 本身二值不可再压，原样保留。
 *
 * 文件格式（.tphoto-lzh，文本可读）：
 *   TPHOTO-LZH 1
 *   W <宽>
 *   H <高>
 *   R|G|B          ← 通道块分隔
 *   T <token 数>   ← 类型流（1 trit/token，可多行）
 *   V <符号数>     ← 值 Huffman：码表行（sym code）×n + 编码流
 *   D <符号数>     ← 距离 Huffman
 *   L <符号数>     ← 长度 Huffman
 *   每个通道三棵树独立（通道分离哲学）
 */

import { toDiff, fromDiff } from "./tritPhotoRLE.js";
import { lzCompressSymbols, toBalTrits, fromBalTrits } from "./tritLZ.js";
import { buildHuffmanTree, huffCodes, huffEncode, huffDecode } from "./tritHuffman.js";

const PER_LINE = 81;
const CH_LABELS = ["R", "G", "B"] as const;

/** 解析 token 流 → 类型位 + 三字段符号流 */
function parseTokens(tokens: string): { types: string; values: number[]; dists: number[]; lens: number[] } {
  const types: string[] = [];
  const values: number[] = [];
  const dists: number[] = [];
  const lens: number[] = [];
  let i = 0;
  const n = tokens.length;
  while (i < n) {
    const t = tokens[i];
    if (t === "0") {
      if (i + 7 > n) throw new Error("字面量 token 截断");
      types.push("0");
      values.push(fromBalTrits(tokens.slice(i + 1, i + 7)));
      i += 7;
    } else {
      if (i + 15 > n) throw new Error("匹配 token 截断");
      types.push("1");
      dists.push(fromBalTrits(tokens.slice(i + 1, i + 9)) + 1);
      lens.push(fromBalTrits(tokens.slice(i + 9, i + 15)) + 3);
      i += 15;
    }
  }
  return { types: types.join(""), values, dists, lens };
}

/** 按符号数组构建三叉 Huffman 码表（Map<sym, code>） */
function buildCodes(syms: number[]): Map<number, string> {
  if (syms.length === 0) return new Map();
  const freqs = new Map<number, number>();
  for (const s of syms) freqs.set(s, (freqs.get(s) ?? 0) + 1);
  return huffCodes(buildHuffmanTree(freqs));
}

/** 单通道 → 文本块 */
function channelBlock(chans: number[]): string {
  const tokens = lzCompressSymbols(chans);
  const { types, values, dists, lens } = parseTokens(tokens);
  const vCodes = buildCodes(values);
  const dCodes = buildCodes(dists);
  const lCodes = buildCodes(lens);

  const vStream = vCodes.size ? huffEncode(values, vCodes) : "";
  const dStream = dCodes.size ? huffEncode(dists, dCodes) : "";
  const lStream = lCodes.size ? huffEncode(lens, lCodes) : "";

  const lines: string[] = [];
  lines.push(`T ${types.length}`);
  for (let i = 0; i < types.length; i += PER_LINE) lines.push(types.slice(i, i + PER_LINE));
  // V
  lines.push(`V ${vCodes.size}`);
  for (const [s, c] of [...vCodes.entries()].sort((a, b) => a[0] - b[0])) lines.push(`${s} ${c}`);
  for (let i = 0; i < vStream.length; i += PER_LINE) lines.push(vStream.slice(i, i + PER_LINE));
  // D
  lines.push(`D ${dCodes.size}`);
  for (const [s, c] of [...dCodes.entries()].sort((a, b) => a[0] - b[0])) lines.push(`${s} ${c}`);
  for (let i = 0; i < dStream.length; i += PER_LINE) lines.push(dStream.slice(i, i + PER_LINE));
  // L
  lines.push(`L ${lCodes.size}`);
  for (const [s, c] of [...lCodes.entries()].sort((a, b) => a[0] - b[0])) lines.push(`${s} ${c}`);
  for (let i = 0; i < lStream.length; i += PER_LINE) lines.push(lStream.slice(i, i + PER_LINE));
  return lines.join("\n");
}

/** 像素数组 → .tphoto-lzh 文本 */
export function photoToLzHuff(
  pixels: Array<{ r: number; g: number; b: number }>,
  width: number,
  height: number,
): string {
  if (pixels.length !== width * height) throw new Error("像素数量不匹配");
  const src = toDiff(pixels);
  const chans: number[][] = [
    src.map((p) => p.r),
    src.map((p) => p.g),
    src.map((p) => p.b),
  ];
  const lines: string[] = [];
  lines.push("TPHOTO-LZH 1");
  lines.push(`W ${width}`);
  lines.push(`H ${height}`);
  for (let c = 0; c < 3; c++) {
    lines.push(CH_LABELS[c]);
    lines.push(channelBlock(chans[c]));
  }
  return lines.join("\n");
}

/** 解析 .tphoto-lzh 三通道块 */
function parseLzHuff(text: string): { width: number; height: number; blocks: Array<{ types: string; vCodes: Map<number, string>; vStream: string; dCodes: Map<number, string>; dStream: string; lCodes: Map<number, string>; lStream: string }> } {
  const trimmed = text.trim();
  const lines = trimmed.split(/\r?\n/);
  const header = lines[0].trim().split(/\s+/);
  if (header[0] !== "TPHOTO-LZH") throw new Error("不是 .tphoto-lzh 文件");
  if (Number(header[1]) !== 1) throw new Error("版本不支持");

  const wLine = lines.find((l) => l.trim().startsWith("W "))!;
  const hLine = lines.find((l) => l.trim().startsWith("H "))!;
  const width = Number(wLine.trim().slice(2));
  const height = Number(hLine.trim().slice(2));
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    throw new Error(`非法尺寸: ${width}×${height}`);
  }

  // 按 R/G/B 分块
  const blocks: Array<{ types: string; vCodes: Map<number, string>; vStream: string; dCodes: Map<number, string>; dStream: string; lCodes: Map<number, string>; lStream: string }> = [];
  let cur = -1;
  const segs: string[][] = [[], [], []];
  for (const l of lines.slice(3)) {
    const t = l.trim();
    const idx = CH_LABELS.indexOf(t as any);
    if (idx >= 0) { cur = idx; continue; }
    if (cur >= 0) segs[cur].push(t);
  }
  for (let c = 0; c < 3; c++) {
    const seg = segs[c];
    // T 行
    const tIdx = seg.findIndex((l) => l.startsWith("T "));
    if (tIdx < 0) throw new Error(`通道 ${CH_LABELS[c]} 缺 T 行`);
    const tokenCount = Number(seg[tIdx].slice(2).trim());
    let types = "";
    let i = tIdx + 1;
    while (i < seg.length && !/^[VDL]\s+\d+$/.test(seg[i])) { types += seg[i].replace(/[^Tt01]/g, ""); i++; }
    if (types.length < tokenCount) throw new Error(`类型流不足: ${types.length} < ${tokenCount}`);

    // 解析三个段：V/D/L
    const readSection = (label: string, startIdx: number): { codes: Map<number, string>; stream: string; nextIdx: number } => {
      const mIdx = seg.slice(startIdx).findIndex((l) => l.startsWith(label + " "));
      if (mIdx < 0) throw new Error(`缺 ${label} 段`);
      const idx2 = startIdx + mIdx;
      const symCount = Number(seg[idx2].slice(2).trim());
      const codes = new Map<number, string>();
      let p = idx2 + 1;
      for (let k = 0; k < symCount; k++) {
        const parts = seg[p].split(/\s+/);
        if (parts.length < 2) throw new Error(`码表行非法: ${seg[p]}`);
        codes.set(Number(parts[0]), parts[1]);
        p++;
      }
      let stream = "";
      while (p < seg.length && !/^[VDL]\s+\d+$/.test(seg[p])) { stream += seg[p].replace(/[^Tt01]/g, ""); p++; }
      return { codes, stream, nextIdx: p };
    };
    const v = readSection("V", i);
    const d = readSection("D", v.nextIdx);
    const l = readSection("L", d.nextIdx);
    blocks.push({ types: types.slice(0, tokenCount), vCodes: v.codes, vStream: v.stream, dCodes: d.codes, dStream: d.stream, lCodes: l.codes, lStream: l.stream });
  }
  return { width, height, blocks };
}

/** .tphoto-lzh 文本 → 像素数组 */
export function lzHuffToPhoto(text: string): {
  pixels: Array<{ r: number; g: number; b: number }>;
  meta: { width: number; height: number; count: number };
} {
  const { width, height, blocks } = parseLzHuff(text);
  const pxCount = width * height;
  const chans: number[][] = [[], [], []];
  for (let c = 0; c < 3; c++) {
    const b = blocks[c];
    // 字面量数 = types 中 '0' 的个数；匹配数 = '1' 的个数
    let litCount = 0, matchCount = 0;
    for (const ch of b.types) { if (ch === "0") litCount++; else matchCount++; }
    const vals = b.vCodes.size ? huffDecode(b.vStream, b.vCodes, litCount) : [];
    const dists = b.dCodes.size ? huffDecode(b.dStream, b.dCodes, matchCount) : [];
    const lens = b.lCodes.size ? huffDecode(b.lStream, b.lCodes, matchCount) : [];
    // 按类型流重建差分值数组
    const out: number[] = [];
    let vi = 0, di = 0, li = 0;
    for (const ch of b.types) {
      if (ch === "0") {
        if (vi >= vals.length) throw new Error("值流不足");
        out.push(vals[vi++]);
      } else {
        if (di >= dists.length || li >= lens.length) throw new Error("匹配流不足");
        const dist = dists[di++];
        const len = lens[li++];
        if (dist > out.length) throw new Error(`距离 ${dist} 超出已输出 ${out.length}`);
        const start = out.length - dist;
        for (let k = 0; k < len && out.length < pxCount; k++) out.push(out[start + k]);
      }
    }
    if (out.length < pxCount) throw new Error("重建不足");
    chans[c] = out.slice(0, pxCount);
  }

  const src: Array<{ r: number; g: number; b: number }> = [];
  for (let i = 0; i < pxCount; i++) src.push({ r: chans[0][i], g: chans[1][i], b: chans[2][i] });
  const pixels = fromDiff(src);
  return { pixels, meta: { width, height, count: pxCount } };
}

export interface LzHuffInspect {
  width: number;
  height: number;
  perChannel: Array<{
    label: string;
    tokenCount: number;
    matchCount: number;
    typeTrits: number;
    vSym: number; vTrits: number;
    dSym: number; dTrits: number;
    lSym: number; lTrits: number;
    totalTrits: number;
  }>;
}

/** 解析 .tphoto-lzh 统计信息 */
export function inspectLzHuff(text: string): LzHuffInspect {
  const { width, height, blocks } = parseLzHuff(text);
  const perChannel = blocks.map((b, c) => {
    let litCount = 0, matchCount = 0;
    for (const ch of b.types) { if (ch === "0") litCount++; else matchCount++; }
    return {
      label: CH_LABELS[c],
      tokenCount: litCount + matchCount,
      matchCount,
      typeTrits: b.types.length,
      vSym: b.vCodes.size,
      vTrits: b.vStream.length,
      dSym: b.dCodes.size,
      dTrits: b.dStream.length,
      lSym: b.lCodes.size,
      lTrits: b.lStream.length,
      totalTrits: b.types.length + b.vStream.length + b.dStream.length + b.lStream.length,
    };
  });
  return { width, height, perChannel };
}
