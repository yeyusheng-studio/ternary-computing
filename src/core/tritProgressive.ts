/**
 * TritProgressive —— 三态量级渐进编码（两级 SNR 渐进，PNG 没有的概念）
 *
 * 待办（discussion-log 第 50 场）：三态金字塔渐进编码。
 *
 * 背景：PNG 渐进 = Adam7 空间交错（7 次扫描，像素访问顺序不同，无清晰度渐进）。
 * 平衡三进制量级分层（verify63）带来 PNG 没有的东西——**SNR（清晰度）渐进**：
 *   先传"粗粒度"全图（量级层），再传"细节"补全。分辨率不变，清晰度递增。
 *
 * 设计（像素域两级，避免差分累积误差）：
 *   6 trit 平衡三进制值 = 量级位 M(高3) + 细节位 L(低3)
 *   但直接从"差分域 mag"还原会累积误差（第 50 场探索证实）→ 改为像素域：
 *   层0（L0，量级层）：每像素值量化到 ±27 粒度（存高 3 位量级）→ 粗图 ≈ 30 dB
 *   层1（L1，细节层）：残差 = 原值 - 量化值，范围 ±13 → 补全 → 无损
 *   两级 SNR：分辨率不变，清晰度从 30dB → 无损（>50dB）
 *
 * 为什么这是原生的：
 *   - 二进制补码无符号位分离 → 不能把"量级"当独立层传输
 *   - 平衡三进制符号内嵌 → 量级天然在高位、独立成层
 *   - PNG 从头到尾没有 SNR 渐进（只有空间交错 Adam7）
 *   - JPEG 渐进有 SNR 渐进，但 DCT 量化有块效应；三进制逐值对称量化无块效应
 *
 * 文件格式（.tphoto-prg，文本可读）：
 *   TPHOTO-PRG 1
 *   W <宽>
 *   H <高>
 *   L0
 *   <每通道：量级层（高3位值 ×27，子格式同 .tphoto-lzh 单通道块）>
 *   L1
 *   <每通道：残差层（原值-量化值，范围 ±13）>
 *
 * 每层复用现有 LZ77 + token 三叉 Huffman 管线（channelBlock 逻辑）。
 * 解码 L0 单独出粗图（量级粒度），L0+L1 无损完整。
 */

import { lzCompressSymbols, fromBalTrits } from "./tritLZ.js";
import { buildHuffmanTree, huffCodes, huffEncode, huffDecode } from "./tritHuffman.js";

const PER_LINE = 81;
/** 每像素 3 通道 */
const CH = 3;
/** 量级粒度（3 trit 满量程 = 27） */
const MAG_GRAN = 3 ** 3;

/** 单通道 → token+Huffman 文本块 + 数据 trit 数 */
function channelBlock(chans: number[]): { text: string; dataTrits: number } {
  const tokens = lzCompressSymbols(chans);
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
  const typeStr = types.join("");
  const buildCodes = (syms: number[]): Map<number, string> => {
    if (syms.length === 0) return new Map();
    const freqs = new Map<number, number>();
    for (const s of syms) freqs.set(s, (freqs.get(s) ?? 0) + 1);
    return huffCodes(buildHuffmanTree(freqs));
  };
  const vCodes = buildCodes(values);
  const dCodes = buildCodes(dists);
  const lCodes = buildCodes(lens);
  const vStream = vCodes.size ? huffEncode(values, vCodes) : "";
  const dStream = dCodes.size ? huffEncode(dists, dCodes) : "";
  const lStream = lCodes.size ? huffEncode(lens, lCodes) : "";

  const lines: string[] = [];
  lines.push(`T ${typeStr.length}`);
  for (let i2 = 0; i2 < typeStr.length; i2 += PER_LINE) lines.push(typeStr.slice(i2, i2 + PER_LINE));
  lines.push(`V ${vCodes.size}`);
  for (const [s, c] of [...vCodes.entries()].sort((a, b) => a[0] - b[0])) lines.push(`${s} ${c}`);
  for (let i2 = 0; i2 < vStream.length; i2 += PER_LINE) lines.push(vStream.slice(i2, i2 + PER_LINE));
  lines.push(`D ${dCodes.size}`);
  for (const [s, c] of [...dCodes.entries()].sort((a, b) => a[0] - b[0])) lines.push(`${s} ${c}`);
  for (let i2 = 0; i2 < dStream.length; i2 += PER_LINE) lines.push(dStream.slice(i2, i2 + PER_LINE));
  lines.push(`L ${lCodes.size}`);
  for (const [s, c] of [...lCodes.entries()].sort((a, b) => a[0] - b[0])) lines.push(`${s} ${c}`);
  for (let i2 = 0; i2 < lStream.length; i2 += PER_LINE) lines.push(lStream.slice(i2, i2 + PER_LINE));
  return { text: lines.join("\n"), dataTrits: typeStr.length + vStream.length + dStream.length + lStream.length };
}

/**
 * 像素数组 → .tphoto-prg 文本（两级量级渐进）
 * @param mode "mag" 只压量级层（粗图模式）/ "full" 双层（无损）
 */
export function photoToProgressive(
  pixels: Array<{ r: number; g: number; b: number }>,
  width: number,
  height: number,
  mode: "mag" | "full" = "full",
): string {
  if (pixels.length !== width * height) throw new Error("像素数量不匹配");
  const lines: string[] = [];
  lines.push("TPHOTO-PRG 1");
  lines.push(`W ${width}`);
  lines.push(`H ${height}`);

  // 像素域量化：mag 值 = round(v/27)*27（对称量化，±13 内残差）
  const mags: Array<{ r: number; g: number; b: number }> = [];
  const dets: Array<{ r: number; g: number; b: number }> = [];
  for (const p of pixels) {
    const m = { r: Math.round(p.r / MAG_GRAN) * MAG_GRAN, g: Math.round(p.g / MAG_GRAN) * MAG_GRAN, b: Math.round(p.b / MAG_GRAN) * MAG_GRAN };
    mags.push(m);
    dets.push({ r: p.r - m.r, g: p.g - m.g, b: p.b - m.b });
  }

  // 层0：量级层（差分 → LZH 管线）
  lines.push("L0");
  const magChans = [
    mags.map((m) => m.r),
    mags.map((m) => m.g),
    mags.map((m) => m.b),
  ];
  for (let c = 0; c < CH; c++) {
    lines.push(`C${c}`);
    // 量级值是 27 的倍数，除以 27 归一化（-9..9）减少熵
    const norm = magChans[c].map((v) => v / MAG_GRAN);
    lines.push(channelBlock(toDiffFromPixels(norm)).text);
  }

  if (mode === "full") {
    // 层1：细节层（残差，范围 ±13 → 直接 LZH）
    lines.push("L1");
    const detChans = [
      dets.map((d) => d.r),
      dets.map((d) => d.g),
      dets.map((d) => d.b),
    ];
    for (let c = 0; c < CH; c++) {
      lines.push(`C${c}`);
      lines.push(channelBlock(detChans[c]).text);
    }
  }
  return lines.join("\n");
}

/** 像素数组 → 差分值数组（Sub filter） */
function toDiffFromPixels(arr: number[]): number[] {
  const out: number[] = [];
  for (let i = 0; i < arr.length; i++) out.push(arr[i] - (i > 0 ? arr[i - 1] : 0));
  return out;
}

/** 差分值数组 → 像素数组（还原） */
function fromDiffArr(arr: number[]): number[] {
  const out: number[] = [];
  for (let i = 0; i < arr.length; i++) out.push(arr[i] + (i > 0 ? out[i - 1] : 0));
  return out;
}

/** 解析块：段首 T/V/D/L + 数据行 */
function parseBlock(lines: string[], startIdx: number): { types: string; vCodes: Map<number, string>; vStream: string; dCodes: Map<number, string>; dStream: string; lCodes: Map<number, string>; lStream: string; nextIdx: number } {
  let i = startIdx;
  if (i >= lines.length || !lines[i].startsWith("T ")) throw new Error("缺 T 行");
  const tokenCount = Number(lines[i].slice(2).trim());
  i++;
  let types = "";
  while (i < lines.length && !/^[VDL]\s+\d+$/.test(lines[i])) { types += lines[i].replace(/[^Tt01]/g, ""); i++; }
  if (types.length < tokenCount) throw new Error(`类型流不足: ${types.length} < ${tokenCount}`);

  const readSection = (label: string, idx: number) => {
    if (idx >= lines.length || !lines[idx].startsWith(label + " ")) throw new Error(`缺 ${label} 段`);
    const symCount = Number(lines[idx].slice(2).trim());
    const codes = new Map<number, string>();
    let p = idx + 1;
    for (let k = 0; k < symCount; k++) {
      const parts = lines[p].split(/\s+/);
      if (parts.length < 2) throw new Error(`码表行非法: ${lines[p]}`);
      codes.set(Number(parts[0]), parts[1]);
      p++;
    }
    let stream = "";
    while (p < lines.length && !/^[VDL]\s+\d+$/.test(lines[p]) && !/^C[012]$/.test(lines[p].trim()) && !/^L[01]$/.test(lines[p].trim())) {
      stream += lines[p].replace(/[^Tt01]/g, "");
      p++;
    }
    return { codes, stream, nextIdx: p };
  };
  const v = readSection("V", i);
  const d = readSection("D", v.nextIdx);
  const l = readSection("L", d.nextIdx);
  return { types: types.slice(0, tokenCount), vCodes: v.codes, vStream: v.stream, dCodes: d.codes, dStream: d.stream, lCodes: l.codes, lStream: l.stream, nextIdx: l.nextIdx };
}

/** 解码通道块 → 差分值数组 */
function decodeBlock(block: ReturnType<typeof parseBlock>, count: number): number[] {
  let litCount = 0, matchCount = 0;
  for (const ch of block.types) { if (ch === "0") litCount++; else matchCount++; }
  const vals = block.vCodes.size ? huffDecode(block.vStream, block.vCodes, litCount) : [];
  const dists = block.dCodes.size ? huffDecode(block.dStream, block.dCodes, matchCount) : [];
  const lens = block.lCodes.size ? huffDecode(block.lStream, block.lCodes, matchCount) : [];
  const out: number[] = [];
  let vi = 0, di = 0, li = 0;
  for (const ch of block.types) {
    if (ch === "0") {
      if (vi >= vals.length) throw new Error("值流不足");
      out.push(vals[vi++]);
    } else {
      if (di >= dists.length || li >= lens.length) throw new Error("匹配流不足");
      const dist = dists[di++];
      const len = lens[li++];
      if (dist > out.length) throw new Error(`距离 ${dist} 超出已输出 ${out.length}`);
      const start = out.length - dist;
      for (let k = 0; k < len && out.length < count; k++) out.push(out[start + k]);
    }
  }
  if (out.length < count) throw new Error("重建不足");
  return out.slice(0, count);
}

/** 解析 .tphoto-prg 头 + 层边界 */
function parsePrg(text: string): { width: number; height: number; lines: string[]; layerStart: Record<string, number> } {
  const trimmed = text.trim();
  const lines = trimmed.split(/\r?\n/);
  const header = lines[0].trim().split(/\s+/);
  if (header[0] !== "TPHOTO-PRG") throw new Error("不是 .tphoto-prg 文件");
  if (Number(header[1]) !== 1) throw new Error("版本不支持");
  const wLine = lines.find((l) => l.trim().startsWith("W "))!;
  const hLine = lines.find((l) => l.trim().startsWith("H "))!;
  const width = Number(wLine.trim().slice(2));
  const height = Number(hLine.trim().slice(2));
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    throw new Error(`非法尺寸: ${width}×${height}`);
  }
  const layerStart: Record<string, number> = {};
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i].trim();
    if (/^L[01]$/.test(t)) layerStart[t] = i;
  }
  return { width, height, lines, layerStart };
}

/** 读一层三通道 */
function readLayer(lines: string[], layerStart: Record<string, number>, layer: string, pxCount: number): number[][] {
  const start = layerStart[layer];
  if (start === undefined) throw new Error(`缺 ${layer} 层`);
  let idx = start + 1;
  const chans: number[][] = [[], [], []];
  for (let c = 0; c < CH; c++) {
    if (idx >= lines.length || !/^C[012]$/.test(lines[idx].trim())) throw new Error(`缺 ${layer} C${c}`);
    idx++;
    const blk = parseBlock(lines, idx);
    chans[c] = decodeBlock(blk, pxCount);
    idx = blk.nextIdx;
  }
  return chans;
}

/** 解码：渐进图 → 像素（L0 粗图，L0+L1 无损） */
export function progressiveToPixels(
  text: string,
): {
  pixels: Array<{ r: number; g: number; b: number }>;
  meta: { width: number; height: number; count: number; layers: string[] };
} {
  const { width, height, lines, layerStart } = parsePrg(text);
  const pxCount = width * height;
  const layers = Object.keys(layerStart);
  const hasL1 = layers.includes("L1");

  // 层0：量级层（归一化差分 → 还原 → ×27）
  const magChans = readLayer(lines, layerStart, "L0", pxCount);
  const magNorm: number[][] = [[], [], []];
  for (let c = 0; c < CH; c++) magNorm[c] = fromDiffArr(magChans[c]);
  const magPix: Array<{ r: number; g: number; b: number }> = [];
  for (let i = 0; i < pxCount; i++) {
    magPix.push({
      r: magNorm[0][i] * MAG_GRAN,
      g: magNorm[1][i] * MAG_GRAN,
      b: magNorm[2][i] * MAG_GRAN,
    });
  }

  if (!hasL1) {
    // 仅 L0：粗图（量级粒度）
    return { pixels: magPix, meta: { width, height, count: pxCount, layers } };
  }

  // 层1：细节层（残差）
  const detChans = readLayer(lines, layerStart, "L1", pxCount);
  const pixels: Array<{ r: number; g: number; b: number }> = [];
  for (let i = 0; i < pxCount; i++) {
    pixels.push({
      r: magPix[i].r + detChans[0][i],
      g: magPix[i].g + detChans[1][i],
      b: magPix[i].b + detChans[2][i],
    });
  }
  return { pixels, meta: { width, height, count: pxCount, layers } };
}

/** 统计信息：各层数据 trit 数 */
export function inspectProgressive(text: string): {
  width: number;
  height: number;
  layers: string[];
  layerTrits: Record<string, number>;
} {
  const { width, height, lines, layerStart } = parsePrg(text);
  const layers = Object.keys(layerStart).sort();
  const layerTrits: Record<string, number> = {};
  for (const layer of layers) {
    const start = layerStart[layer];
    const end = layer === "L0" && layers.includes("L1") ? layerStart["L1"] : lines.length;
    let trits = 0;
    for (let i = start + 1; i < end; i++) {
      const t = lines[i].trim();
      if (/^[Tt01]+$/.test(t)) trits += t.length;
    }
    layerTrits[layer] = trits;
  }
  return { width, height, layers, layerTrits };
}
