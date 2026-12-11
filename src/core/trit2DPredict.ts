/**
 * Trit2DPredict —— 三进制 2D 预测（PNG Up/Paeth filter 等价物）
 *
 * 待办（discussion-log 第 46 场）：2D 预测是细节噪声图落后的解（verify68 暴露）。
 *
 * 背景：verify68 512×512 细节噪声图落后 PNG 12%——我们只有左差分（Sub filter），
 * PNG 高频图靠 Up（上邻）和 Paeth（上/左/左上三邻预测）压熵。本模块补上。
 *
 * 设计（原生三进制，不翻译）：
 * - 差分方向：像素值 - 上邻（Up filter），行首像素保留原值
 *   （比 Paeth 简单，但上/左二选一已吃掉大多数高频）
 * - 为什么"上"而不是"左上"：行首保留原值，其余全用上邻差——
 *   与 Sub（左）互补：Sub 吃水平平滑（渐变/连续区），Up 吃垂直平滑（高频纹理）
 * - 与 LZ77 组合：2D 预测后残差更小 → 差分值符号集更集中 → LZ77 匹配 + Huffman 更高效
 *
 * 目标：细节图残差熵显著下降，追平/反超 PNG 的 Paeth。
 *
 * 用法：photoToLzHuff2D / lzHuff2DToPhoto（差分=上邻，行首保留），
 * 内部复用 tritLZHuff 的 LZ77+token Huffman 管线。
 */

import { lzCompressSymbols, fromBalTrits } from "./tritLZ.js";
import { buildHuffmanTree, huffCodes, huffEncode, huffDecode } from "./tritHuffman.js";
import { toDiff } from "./tritPhotoRLE.js";

/**
 * 2D 差分（上邻预测）：像素值 - 上一行同列值；行首像素保留原值。
 * 输入：原像素数组 + 宽。输出：差分像素数组（行首为原值，其余为上邻差）。
 */
export function toDiff2D(
  pixels: Array<{ r: number; g: number; b: number }>,
  width: number,
): Array<{ r: number; g: number; b: number }> {
  const out: Array<{ r: number; g: number; b: number }> = [];
  for (let i = 0; i < pixels.length; i++) {
    const p = pixels[i];
    if (i < width) {
      // 第一行：保留原值（没有上邻）
      out.push({ ...p });
    } else {
      const up = pixels[i - width];
      out.push({ r: p.r - up.r, g: p.g - up.g, b: p.b - up.b });
    }
  }
  return out;
}

/**
 * 2D 差分还原：差分像素数组 + 宽 → 原像素。
 * 行首取原值，其余 = 上邻原值 + 差分。
 */
export function fromDiff2D(
  diffs: Array<{ r: number; g: number; b: number }>,
  width: number,
): Array<{ r: number; g: number; b: number }> {
  const out: Array<{ r: number; g: number; b: number }> = [];
  for (let i = 0; i < diffs.length; i++) {
    const d = diffs[i];
    if (i < width) {
      out.push({ ...d });
    } else {
      const up = out[i - width];
      out.push({ r: up.r + d.r, g: up.g + d.g, b: up.b + d.b });
    }
  }
  return out;
}

/**
 * Paeth 三邻差分（PNG Paeth filter 等价物）：
 * 像素值 - Paeth 预测值（从 左 a / 上 b / 左上 c 中选最接近 a+b-c 的）。
 * 第一行像素 = 上一行不存在 → 退化为 Sub（左差，行首保留原值）；
 * 列首（每行第一列）无左邻 → 退化为 Up（上差）。
 * 输出：差分像素数组。
 */
export function toDiffPaeth(
  pixels: Array<{ r: number; g: number; b: number }>,
  width: number,
): Array<{ r: number; g: number; b: number }> {
  const out: Array<{ r: number; g: number; b: number }> = [];
  const n = pixels.length;
  for (let i = 0; i < n; i++) {
    const p = pixels[i];
    const inFirstRow = i < width;
    const inFirstCol = i % width === 0;
    if (inFirstRow && inFirstCol) {
      // 左上角：无上无左，保留原值
      out.push({ ...p });
      continue;
    }
    const a = inFirstCol ? 0 : pixels[i - 1].r; // 左
    const b = inFirstRow ? 0 : pixels[i - width].r; // 上
    const c = inFirstRow || inFirstCol ? 0 : pixels[i - width - 1].r; // 左上
    const pr = paeth(a, b, c);
    const ag = inFirstCol ? 0 : pixels[i - 1].g;
    const bg = inFirstRow ? 0 : pixels[i - width].g;
    const cg = inFirstRow || inFirstCol ? 0 : pixels[i - width - 1].g;
    const pg = paeth(ag, bg, cg);
    const ab = inFirstCol ? 0 : pixels[i - 1].b;
    const bb = inFirstRow ? 0 : pixels[i - width].b;
    const cb = inFirstRow || inFirstCol ? 0 : pixels[i - width - 1].b;
    const pb = paeth(ab, bb, cb);
    out.push({ r: p.r - pr, g: p.g - pg, b: p.b - pb });
  }
  return out;
}

/** Paeth 预测器：选 左a/上b/左上c 中最接近 a+b-c 的 */
export function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

/**
 * Paeth 差分还原：差分像素数组 + 宽 → 原像素。
 * 还原 = 原值 = 差分 + Paeth 预测（预测用已还原的相邻像素算）。
 */
export function fromDiffPaeth(
  diffs: Array<{ r: number; g: number; b: number }>,
  width: number,
): Array<{ r: number; g: number; b: number }> {
  const out: Array<{ r: number; g: number; b: number }> = [];
  const n = diffs.length;
  for (let i = 0; i < n; i++) {
    const d = diffs[i];
    const inFirstRow = i < width;
    const inFirstCol = i % width === 0;
    if (inFirstRow && inFirstCol) {
      out.push({ ...d });
      continue;
    }
    const a = inFirstCol ? 0 : out[i - 1].r;
    const b = inFirstRow ? 0 : out[i - width].r;
    const c = inFirstRow || inFirstCol ? 0 : out[i - width - 1].r;
    const pr = paeth(a, b, c);
    const ag = inFirstCol ? 0 : out[i - 1].g;
    const bg = inFirstRow ? 0 : out[i - width].g;
    const cg = inFirstRow || inFirstCol ? 0 : out[i - width - 1].g;
    const pg = paeth(ag, bg, cg);
    const ab = inFirstCol ? 0 : out[i - 1].b;
    const bb = inFirstRow ? 0 : out[i - width].b;
    const cb = inFirstRow || inFirstCol ? 0 : out[i - width - 1].b;
    const pb = paeth(ab, bb, cb);
    out.push({ r: d.r + pr, g: d.g + pg, b: d.b + pb });
  }
  return out;
}

/**
 * 像素数组 → .tphoto-lzh2d 文本（每通道自适应 Sub/Up/Paeth 预测 + LZ77 + token Huffman）
 * 格式：R/G/B 块，通道标记行 `R sub` / `R up` / `R paeth` 记录方向。
 * 每通道分别试 Sub（左差）/ Up（上差）/ Paeth（三邻）完整管线，选数据 trit 少的。
 */
export function photoToLzHuff2D(
  pixels: Array<{ r: number; g: number; b: number }>,
  width: number,
  height: number,
  window: number = autoWindow(width),
): string {
  if (pixels.length !== width * height) throw new Error("像素数量不匹配");
  const subDiffs = toDiff(pixels);
  const upDiffs = toDiff2D(pixels, width);
  const paethDiffs = toDiffPaeth(pixels, width);
  const lines: string[] = [];
  lines.push("TPHOTO-LZH2D 1");
  lines.push(`W ${width}`);
  lines.push(`H ${height}`);
  const chans = ["r", "g", "b"] as const;
  for (let c = 0; c < 3; c++) {
    const k = chans[c];
    const subArr = subDiffs.map((d) => d[k]);
    const upArr = upDiffs.map((d) => d[k]);
    const paethArr = paethDiffs.map((d) => d[k]);
    const subBlock = channelBlock(subArr, window);
    const upBlock = channelBlock(upArr, window);
    const paethBlock = channelBlock(paethArr, window);
    // 选数据 trit 最少的（平局偏好：sub < up < paeth）
    let best = "sub";
    let bestBlock = subBlock;
    if (upBlock.dataTrits < bestBlock.dataTrits) { best = "up"; bestBlock = upBlock; }
    if (paethBlock.dataTrits < bestBlock.dataTrits) { best = "paeth"; bestBlock = paethBlock; }
    lines.push(`${chans[c].toUpperCase()} ${best}`);
    lines.push(bestBlock.text);
  }
  return lines.join("\n");
}

/**
 * 行级自适应方向版本（TPHOTO-LZH2D 版本 2）：
 * 每通道每行独立选 Sub/Up/Paeth（按残差绝对值之和启发式，verify74 同款），
 * 方向流 1 trit/行（T=sub, 0=up, 1=paeth），通道标记行 `R T0T1T...`。
 * 第 69 场待办落地：verify74 已证"逐行最优预测+算术编码"可达信息论下界≈PNG，
 * 本函数把逐行自适应能力落到真实格式（LZ77 + token Huffman），目标是真实照片从 1.28× 追平。
 * 每行差分语义与 v1 完全一致（sub 跨行连续、up 行首用上邻、paeth 行首退化为 up），仅方向按行独立。
 */
/**
 * LZ77 窗口自适应规则（第 71 场 verify95 验证）：
 * 通道分离后每通道每行 = width 个符号，窗口 < width 时跨行匹配全断（1024 平滑图 0.720× 退化根因）。
 * window = clamp(width*4, 512, 2048)：512/1024 两档实测全部最优或持平；
 * 距离字段 8 trit 上限 3281（toBalTrits(dist-1,8)），2048 安全不需改字段。
 * 窗口是纯压缩端参数（解码端 lzDecompressSymbols 不依赖窗口），格式不变、解码兼容。
 */
export function autoWindow(width: number): number {
  return Math.max(512, Math.min(2048, width * 4));
}

export type RowHeuristic = "abs" | "entropy";

/** 行级自适应方向编码（photoToLzHuff2DL 的可选启发式入口，供验证选择标准） */
export function photoToLzHuff2DL(
  pixels: Array<{ r: number; g: number; b: number }>,
  width: number,
  height: number,
  heuristic: RowHeuristic = "abs",
  window: number = autoWindow(width),
): string {
  if (pixels.length !== width * height) throw new Error("像素数量不匹配");
  const lines: string[] = [];
  lines.push("TPHOTO-LZH2D 2");
  lines.push(`W ${width}`);
  lines.push(`H ${height}`);
  const chans = ["r", "g", "b"] as const;
  for (let c = 0; c < 3; c++) {
    const k = chans[c];
    const { diffs, dirs } = rowDiffBest(pixels, width, height, k, heuristic);
    lines.push(`${chans[c].toUpperCase()} ${dirs.map((d) => DIR_CHAR[d]).join("")}`);
    lines.push(channelBlock(diffs, window).text);
  }
  return lines.join("\n");
}

/** 方向字符映射（T=sub, 0=up, 1=paeth，1 trit/行） */
const DIR_CHAR = { sub: "T", up: "0", paeth: "1" } as const;
const CHAR_DIR: Record<string, "sub" | "up" | "paeth"> = { T: "sub", t: "sub", "0": "up", "1": "paeth" };

/** 逐行选最优方向，返回拼接差分 + 每行方向（平局偏好 sub<up<paeth） */
function rowDiffBest(
  pixels: Array<{ r: number; g: number; b: number }>,
  width: number,
  height: number,
  k: "r" | "g" | "b",
  heuristic: RowHeuristic,
): { diffs: number[]; dirs: Array<"sub" | "up" | "paeth"> } {
  const diffs: number[] = [];
  const dirs: Array<"sub" | "up" | "paeth"> = [];
  for (let y = 0; y < height; y++) {
    const rowStart = y * width;
    const rSub: number[] = [], rUp: number[] = [], rPaeth: number[] = [];
    for (let x = 0; x < width; x++) {
      const i = rowStart + x;
      const p = pixels[i][k];
      const a = x > 0 ? pixels[i - 1][k] : 0;
      const b = y > 0 ? pixels[i - width][k] : 0;
      const c = x > 0 && y > 0 ? pixels[i - width - 1][k] : 0;
      rSub.push(p - a);
      rUp.push(p - b);
      rPaeth.push(p - paeth(a, b, c));
    }
    // 启发式：abs = 残差绝对值之和；entropy = 残差符号熵（对 Huffman 更友好）
    const costSub = heuristic === "entropy" ? rowEntropy(rSub) : rSub.reduce((s, v) => s + Math.abs(v), 0);
    const costUp = heuristic === "entropy" ? rowEntropy(rUp) : rUp.reduce((s, v) => s + Math.abs(v), 0);
    const costPaeth = heuristic === "entropy" ? rowEntropy(rPaeth) : rPaeth.reduce((s, v) => s + Math.abs(v), 0);
    let best: "sub" | "up" | "paeth" = "sub";
    if (costUp < costSub && costUp <= costPaeth) best = "up";
    else if (costPaeth < costSub && costPaeth < costUp) best = "paeth";
    const arr = best === "sub" ? rSub : best === "up" ? rUp : rPaeth;
    dirs.push(best);
    for (const v of arr) diffs.push(v);
  }
  return { diffs, dirs };
}

/** 残差符号熵（bit/符号）——LZ77+Huffman 方向的近似码长估计 */
function rowEntropy(vals: number[]): number {
  const freq = new Map<number, number>();
  for (const v of vals) freq.set(v, (freq.get(v) ?? 0) + 1);
  let h = 0;
  const n = vals.length;
  for (const f of freq.values()) {
    const p = f / n;
    h -= p * Math.log2(p);
  }
  return h;
}

const PER_LINE = 81;
const CH_LABELS = ["R", "G", "B"] as const;

/** 单通道 → 文本块（同 tritLZHuff.channelBlock），返回文本 + 数据 trit 数。window 可选（大图自适应） */
function channelBlock(chans: number[], window?: number): { text: string; dataTrits: number } {
  const tokens = lzCompressSymbols(chans, window);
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
  lines.push(`V ${vCodes.size}`);
  for (const [s, c] of [...vCodes.entries()].sort((a, b) => a[0] - b[0])) lines.push(`${s} ${c}`);
  for (let i = 0; i < vStream.length; i += PER_LINE) lines.push(vStream.slice(i, i + PER_LINE));
  lines.push(`D ${dCodes.size}`);
  for (const [s, c] of [...dCodes.entries()].sort((a, b) => a[0] - b[0])) lines.push(`${s} ${c}`);
  for (let i = 0; i < dStream.length; i += PER_LINE) lines.push(dStream.slice(i, i + PER_LINE));
  lines.push(`L ${lCodes.size}`);
  for (const [s, c] of [...lCodes.entries()].sort((a, b) => a[0] - b[0])) lines.push(`${s} ${c}`);
  for (let i = 0; i < lStream.length; i += PER_LINE) lines.push(lStream.slice(i, i + PER_LINE));
  return { text: lines.join("\n"), dataTrits: types.length + vStream.length + dStream.length + lStream.length };
}

/** 解析 token 流（同 tritLZHuff.parseTokens） */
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

/** .tphoto-lzh2d 文本 → 像素数组（v1 按每通道方向 / v2 按每行方向还原） */
export function lzHuff2DToPhoto(text: string): {
  pixels: Array<{ r: number; g: number; b: number }>;
  meta: { width: number; height: number; count: number };
} {
  const { width, height, blocks, dirs, version } = parseLzHuff(text);
  const pxCount = width * height;
  const chans: number[][] = [[], [], []];
  for (let c = 0; c < 3; c++) {
    const b = blocks[c];
    let litCount = 0, matchCount = 0;
    for (const ch of b.types) { if (ch === "0") litCount++; else matchCount++; }
    const vals = b.vCodes.size ? huffDecode(b.vStream, b.vCodes, litCount) : [];
    const dists = b.dCodes.size ? huffDecode(b.dStream, b.dCodes, matchCount) : [];
    const lens = b.lCodes.size ? huffDecode(b.lStream, b.lCodes, matchCount) : [];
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

  // 还原：v1 每通道方向 / v2 每行方向（sub=左邻跨行连续，up=上邻行首用上邻，paeth=三邻行首退化 up）
  const pixels: Array<{ r: number; g: number; b: number }> = new Array(pxCount);
  const keys = ["r", "g", "b"] as const;
  for (let i = 0; i < pxCount; i++) {
    const px: { r: number; g: number; b: number } = { r: 0, g: 0, b: 0 };
    const y = Math.floor(i / width);
    const x = i % width;
    const inFirstRow = i < width;
    const inFirstCol = x === 0;
    for (let c = 0; c < 3; c++) {
      const k = keys[c];
      const v = chans[c][i];
      const dir =
        version === 2
          ? (dirs[c] as Array<"sub" | "up" | "paeth">)[y]
          : (dirs[c] as "sub" | "up" | "paeth");
      if (dir === "sub") {
        // v2: 行内重置（行首保留原值）；v1: 跨行连续（与 toDiff 一致）
        px[k] = v + (version === 2 ? (x > 0 ? pixels[i - 1][k] : 0) : i > 0 ? pixels[i - 1][k] : 0);
      } else if (dir === "up") {
        px[k] = v + (i >= width ? pixels[i - width][k] : 0);
      } else { // paeth
        if (inFirstRow && inFirstCol) {
          px[k] = v;
        } else {
          const a = inFirstCol ? 0 : pixels[i - 1][k];
          const b = inFirstRow ? 0 : pixels[i - width][k];
          const c2 = inFirstRow || inFirstCol ? 0 : pixels[i - width - 1][k];
          px[k] = v + paeth(a, b, c2);
        }
      }
    }
    pixels[i] = px;
  }
  return { pixels, meta: { width, height, count: pxCount } };
}

interface LzHuff2DBlock {
  types: string;
  vCodes: Map<number, string>;
  vStream: string;
  dCodes: Map<number, string>;
  dStream: string;
  lCodes: Map<number, string>;
  lStream: string;
}

/** 解析 .tphoto-lzh2d 三通道块（v1 含全局方向 / v2 含逐行方向流） */
function parseLzHuff(text: string): {
  width: number; height: number; blocks: LzHuff2DBlock[];
  dirs: Array<"sub" | "up" | "paeth" | Array<"sub" | "up" | "paeth">>;
  version: 1 | 2;
} {
  const trimmed = text.trim();
  const lines = trimmed.split(/\r?\n/);
  const header = lines[0].trim().split(/\s+/);
  if (header[0] !== "TPHOTO-LZH2D") throw new Error("不是 .tphoto-lzh2d 文件");
  const version = Number(header[1]) as 1 | 2;
  if (version !== 1 && version !== 2) throw new Error("版本不支持");

  const wLine = lines.find((l) => l.trim().startsWith("W "))!;
  const hLine = lines.find((l) => l.trim().startsWith("H "))!;
  const width = Number(wLine.trim().slice(2));
  const height = Number(hLine.trim().slice(2));
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    throw new Error(`非法尺寸: ${width}×${height}`);
  }

  const blocks: Array<{ types: string; vCodes: Map<number, string>; vStream: string; dCodes: Map<number, string>; dStream: string; lCodes: Map<number, string>; lStream: string }> = [];
  const dirs: Array<"sub" | "up" | "paeth" | Array<"sub" | "up" | "paeth">> = [];
  let cur = -1;
  const segs: string[][] = [[], [], []];
  for (const l of lines.slice(3)) {
    const t = l.trim();
    const m = t.match(/^(R|G|B)(?:\s+(\S+))?$/i);
    if (m) {
      const ci = CH_LABELS.indexOf(m[1].toUpperCase() as any);
      if (ci >= 0) {
        cur = ci;
        const dirField = m[2];
        if (!dirField || /^(sub|up|paeth)$/i.test(dirField)) {
          dirs.push((dirField ?? "sub").toLowerCase() as "sub" | "up" | "paeth");
        } else {
          // v2 方向流：每行 1 trit（T=sub, 0=up, 1=paeth）
          const stream = dirField.replace(/[^Tt01]/g, "");
          if (stream.length !== height) throw new Error(`方向流长度 ${stream.length} != 行数 ${height}`);
          dirs.push([...stream].map((ch) => CHAR_DIR[ch]));
        }
      }
      continue;
    }
    if (cur >= 0) segs[cur].push(t);
  }
  for (let c = 0; c < 3; c++) {
    const seg = segs[c];
    const tIdx = seg.findIndex((l) => l.startsWith("T "));
    if (tIdx < 0) throw new Error(`通道 ${CH_LABELS[c]} 缺 T 行`);
    const tokenCount = Number(seg[tIdx].slice(2).trim());
    let types = "";
    let i = tIdx + 1;
    while (i < seg.length && !/^[VDL]\s+\d+$/.test(seg[i])) { types += seg[i].replace(/[^Tt01]/g, ""); i++; }
    if (types.length < tokenCount) throw new Error(`类型流不足: ${types.length} < ${tokenCount}`);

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
  return { width, height, blocks, dirs, version };
}

export interface LzHuff2DInspect {
  width: number;
  height: number;
  version: 1 | 2;
  perChannel: Array<{
    label: string;
    /** v1: 全局方向；v2: "sub×n up×m paeth×k" 行分布 */
    dir: string;
    tokenCount: number;
    matchCount: number;
    typeTrits: number;
    vSym: number; vTrits: number;
    dSym: number; dTrits: number;
    lSym: number; lTrits: number;
    totalTrits: number;
  }>;
}

/** 解析 .tphoto-lzh2d 统计信息 */
export function inspectLzHuff2D(text: string): LzHuff2DInspect {
  const { width, height, blocks, dirs, version } = parseLzHuff(text);
  const perChannel = blocks.map((b, c) => {
    let litCount = 0, matchCount = 0;
    for (const ch of b.types) { if (ch === "0") litCount++; else matchCount++; }
    const d = dirs[c];
    const dir = Array.isArray(d)
      ? (() => {
          const cnt: Record<string, number> = { sub: 0, up: 0, paeth: 0 };
          for (const x of d) cnt[x]++;
          return `sub×${cnt.sub} up×${cnt.up} paeth×${cnt.paeth}`;
        })()
      : d;
    return {
      label: CH_LABELS[c],
      dir,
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
  return { width, height, version, perChannel };
}
