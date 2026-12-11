/**
 * TritLZA —— LZ77 + 三态算术编码（DEFLATE 两层结构，熵编码层自适应）
 *
 * 待办（discussion-log 第 52 场）：算术编码接入完整压缩管线。
 *
 * 背景：verify72 证明三态算术编码对**大字段偏斜分布**逼近熵（0.0918 bit/符号），
 * 但小字段有 K=64 固定开销吃亏（verify72 诚实边界 + verify72 前置实验确认）：
 *   C0 值(2888): Huffman 8842 vs 算术 8717（算术省 125）
 *   C1 值(7):   Huffman 9   vs 算术 70（Huffman 省 61）
 * → **没有万能编码器**，每字段自适应选 Huffman / 算术 取小者。
 *
 * 管线：
 *   差分预测 → 通道分离 → 每通道 LZ77 → token 解析 → 每字段(值/距/长)：
 *     Huffman（三叉）或 算术（三态范围编码）自适应 → 类型位原样 → 打包
 *
 * 文件格式（.tphoto-lza，文本可读）：
 *   TPHOTO-LZA 1
 *   W <宽>
 *   H <高>
 *   R|G|B
 *   T <token 数>
 *   <类型位流（1 trit/token）>
 *   V H|A <符号数>   ← 值：Huffman(H) 或 算术(A)
 *     （H）码表行 ×n + 编码流
 *     （A）频率行（sym count）×n + 编码流（算术编码后可直接打包）
 *   D H|A <符号数>
 *   L H|A <符号数>
 */

import { toDiff, fromDiff } from "./tritPhotoRLE.js";
import { lzCompressSymbols, fromBalTrits } from "./tritLZ.js";
import { buildHuffmanTree, huffCodes, huffEncode, huffDecode } from "./tritHuffman.js";
import { buildModel, arithEncode, arithDecode, ProbModel } from "./tritArith.js";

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

/** 按符号数组构建三叉 Huffman 码表 */
function buildCodes(syms: number[]): Map<number, string> {
  if (syms.length === 0) return new Map();
  const freqs = new Map<number, number>();
  for (const s of syms) freqs.set(s, (freqs.get(s) ?? 0) + 1);
  return huffCodes(buildHuffmanTree(freqs));
}

/** 符号数组频率 */
function buildFreqs(syms: number[]): Map<number, number> {
  const freqs = new Map<number, number>();
  for (const s of syms) freqs.set(s, (freqs.get(s) ?? 0) + 1);
  return freqs;
}

/**
 * 字段编码结果：选择 Huffman 或算术（取数据 trit 少的）
 */
interface FieldEnc {
  method: "H" | "A";
  header: string;      // 码表（Huffman）或频率（算术）文本行
  data: string;        // 编码流（纯 T/0/1）
  dataTrits: number;   // 编码流 trit 数（用于选择）
  model?: ProbModel;   // 算术模型（解码用）
  codes?: Map<number, string>; // Huffman 码表（解码用）
}

/** 编码单个字段，自适应选 Huffman/算术 */
function encodeField(syms: number[]): FieldEnc {
  if (syms.length === 0) return { method: "H", header: "", data: "", dataTrits: 0, codes: new Map() };
  // Huffman
  const codes = buildCodes(syms);
  const hStream = huffEncode(syms, codes);
  const hTrits = hStream.length;
  const hHeader = [...codes.entries()].sort((a, b) => a[0] - b[0]).map(([s, c]) => `${s} ${c}`).join("\n");

  // 算术
  const freqs = buildFreqs(syms);
  const model = buildModel(freqs);
  const aStream = arithEncode(syms as any, model);
  const aTrits = aStream.length;
  const aHeader = [...freqs.entries()].sort((a, b) => a[0] - b[0]).map(([s, c]) => `${s} ${c}`).join("\n");

  if (aTrits < hTrits) {
    return { method: "A", header: aHeader, data: aStream, dataTrits: aTrits, model };
  }
  return { method: "H", header: hHeader, data: hStream, dataTrits: hTrits, codes };
}

/** 单通道 → 文本块 */
function channelBlock(chans: number[]): { text: string; dataTrits: number } {
  const tokens = lzCompressSymbols(chans);
  const { types, values, dists, lens } = parseTokens(tokens);
  const vEnc = encodeField(values);
  const dEnc = encodeField(dists);
  const lEnc = encodeField(lens);

  const lines: string[] = [];
  lines.push(`T ${types.length}`);
  for (let i = 0; i < types.length; i += PER_LINE) lines.push(types.slice(i, i + PER_LINE));

  const emitField = (label: string, enc: FieldEnc) => {
    // 第 3 个数字 = 符号数（码表/频率行数）
    const symCount = enc.method === "H"
      ? (enc.codes ? enc.codes.size : 0)
      : (enc.model ? enc.model.syms.length : 0);
    lines.push(`${label} ${enc.method} ${symCount}`);
    if (enc.header) lines.push(enc.header);
    for (let i = 0; i < enc.data.length; i += PER_LINE) lines.push(enc.data.slice(i, i + PER_LINE));
  };
  emitField("V", vEnc);
  emitField("D", dEnc);
  emitField("L", lEnc);

  return { text: lines.join("\n"), dataTrits: types.length + vEnc.dataTrits + dEnc.dataTrits + lEnc.dataTrits };
}

/** 像素数组 → .tphoto-lza 文本 */
export function photoToLza(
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
  lines.push("TPHOTO-LZA 1");
  lines.push(`W ${width}`);
  lines.push(`H ${height}`);
  for (let c = 0; c < 3; c++) {
    lines.push(CH_LABELS[c]);
    lines.push(channelBlock(chans[c]).text);
  }
  return lines.join("\n");
}

/** 解析 .tphoto-lza 三通道块 */
function parseLza(text: string): { width: number; height: number; blocks: Array<{ types: string; fields: Array<{ label: string; method: "H" | "A"; symCount: number; header: string[]; data: string }> }> } {
  const trimmed = text.trim();
  const lines = trimmed.split(/\r?\n/);
  const header = lines[0].trim().split(/\s+/);
  if (header[0] !== "TPHOTO-LZA") throw new Error("不是 .tphoto-lza 文件");
  if (Number(header[1]) !== 1) throw new Error("版本不支持");

  const wLine = lines.find((l) => l.trim().startsWith("W "))!;
  const hLine = lines.find((l) => l.trim().startsWith("H "))!;
  const width = Number(wLine.trim().slice(2));
  const height = Number(hLine.trim().slice(2));
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    throw new Error(`非法尺寸: ${width}×${height}`);
  }

  const blocks: Array<{ types: string; fields: Array<{ label: string; method: "H" | "A"; symCount: number; header: string[]; data: string }> }> = [];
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
    const tIdx = seg.findIndex((l) => l.startsWith("T "));
    if (tIdx < 0) throw new Error(`通道 ${CH_LABELS[c]} 缺 T 行`);
    const tokenCount = Number(seg[tIdx].slice(2).trim());
    let types = "";
    let i = tIdx + 1;
    while (i < seg.length && !/^[VDL] [HA] \d+$/.test(seg[i])) { types += seg[i].replace(/[^Tt01]/g, ""); i++; }
    if (types.length < tokenCount) throw new Error(`类型流不足: ${types.length} < ${tokenCount}`);

    const fields: Array<{ label: string; method: "H" | "A"; symCount: number; header: string[]; data: string }> = [];
    for (const label of ["V", "D", "L"]) {
      const mIdx = seg.slice(i).findIndex((l) => l.startsWith(label + " "));
      if (mIdx < 0) throw new Error(`缺 ${label} 字段`);
      const idx2 = i + mIdx;
      const parts = seg[idx2].split(/\s+/);
      const method = parts[1] as "H" | "A";
      const symCount = Number(parts[2]);
      // header 行：Huffman 码表行（sym code）或算术频率行（sym count）
      const headerLines: string[] = [];
      let p = idx2 + 1;
      for (let k = 0; k < symCount; k++) {
        headerLines.push(seg[p]);
        p++;
      }
      // data 流：纯 T/0/1 直到下一字段标记
      let data = "";
      while (p < seg.length && !/^[VDL] [HA] \d+$/.test(seg[p])) {
        if (/^[Tt01]+$/.test(seg[p])) data += seg[p];
        p++;
      }
      fields.push({ label, method, symCount, header: headerLines, data });
      i = p;
    }
    blocks.push({ types: types.slice(0, tokenCount), fields });
  }
  return { width, height, blocks };
}

/** 解码单个字段 */
function decodeField(field: { method: "H" | "A"; symCount: number; header: string[]; data: string }, count: number): number[] {
  if (count === 0) return [];
  if (field.method === "H") {
    const codes = new Map<number, string>();
    for (const h of field.header) {
      const parts = h.split(/\s+/);
      codes.set(Number(parts[0]), parts[1]);
    }
    return huffDecode(field.data, codes, count);
  } else {
    const freqs = new Map<number, number>();
    for (const h of field.header) {
      const parts = h.split(/\s+/);
      freqs.set(Number(parts[0]), Number(parts[1]));
    }
    const model = buildModel(freqs);
    return arithDecode(field.data, model, count) as unknown as number[];
  }
}

/** .tphoto-lza 文本 → 像素数组 */
export function lzaToPhoto(text: string): {
  pixels: Array<{ r: number; g: number; b: number }>;
  meta: { width: number; height: number; count: number };
} {
  const { width, height, blocks } = parseLza(text);
  const pxCount = width * height;
  const chans: number[][] = [[], [], []];
  for (let c = 0; c < 3; c++) {
    const b = blocks[c];
    let litCount = 0, matchCount = 0;
    for (const ch of b.types) { if (ch === "0") litCount++; else matchCount++; }
    const vals = decodeField(b.fields[0], litCount);
    const dists = decodeField(b.fields[1], matchCount);
    const lens = decodeField(b.fields[2], matchCount);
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

/** 统计信息 */
export function inspectLza(text: string): {
  width: number;
  height: number;
  perChannel: Array<{
    label: string;
    tokenCount: number;
    matchCount: number;
    typeTrits: number;
    fields: Array<{ label: string; method: "H" | "A"; symCount: number; dataTrits: number }>;
    totalTrits: number;
  }>;
} {
  const { width, height, blocks } = parseLza(text);
  const perChannel = blocks.map((b, c) => {
    let litCount = 0, matchCount = 0;
    for (const ch of b.types) { if (ch === "0") litCount++; else matchCount++; }
    let total = b.types.length;
    const fields = b.fields.map((f) => {
      total += f.data.length;
      return { label: f.label, method: f.method, symCount: f.symCount, dataTrits: f.data.length };
    });
    return {
      label: CH_LABELS[c],
      tokenCount: litCount + matchCount,
      matchCount,
      typeTrits: b.types.length,
      fields,
      totalTrits: total,
    };
  });
  return { width, height, perChannel };
}
