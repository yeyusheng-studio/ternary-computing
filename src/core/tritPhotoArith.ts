/**
 * TritPhotoArith —— 纯预测自适应 + 三态算术编码（无 LZ77，真实照片专用）
 *
 * 待办（discussion-log 第 72/73 场）：真实照片无损追近 PNG。
 *
 * 背景：verify74 已证"逐行最优预测 + 三进制算术编码"可达信息论下界 ≈ PNG，
 * 但 LZA/LZH（含 LZ77）在真实照片落后 ~1.25×——token 结构开销（类型位+匹配负收益）
 * 在无重复纹理的照片上是纯浪费。verify73（第 73 场探针）证实：
 *   纯预测自适应+算术(无 LZ77): 512 真实照片 0.992× ≈ PNG
 *   LZA(Sub+LZ77+算术):         512 真实照片 1.255×
 * 即跳过 LZ77、直接用"逐行最优预测 + 每通道算术编码"即可追平 PNG。
 *
 * 管线与文件格式（.tphoto-arith，文本可读）：
 *   TPHOTO-ARITH 1
 *   W <宽>
 *   H <高>
 *   R <方向流: T/0/1 每行 1 trit（T=sub 0=up 1=paeth）>   ← 逐行最优预测方向
 *   G <方向流>
 *   B <方向流>
 *   <通道块 ×3>：
 *     C <符号数>
 *     <频率行：sym count> ×n
 *     <算术编码流 T/0/1>
 *
 * 解码 = 每通道按方向流逐行还原差分 → 拼接像素，与 lzh2d v2 的还原语义一致
 * （sub=行首保留原值、up=行首用上邻、paeth=行首退化 up）。
 */

import { buildModel, arithEncode, arithDecode, ProbModel } from "./tritArith.js";

const PER_LINE = 81;
const CH_LABELS = ["R", "G", "B"] as const;
const DIR_CHAR = { sub: "T", up: "0", paeth: "1" } as const;
const CHAR_DIR: Record<string, "sub" | "up" | "paeth"> = { T: "sub", t: "sub", "0": "up", "1": "paeth" };

/** Paeth 预测器（PNG 同款） */
function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

/** 逐行最优预测（Sub/Up/Paeth 按残差绝对值之和），返回每通道差分 + 每行方向 */
function rowDiffBest(
  pixels: Array<{ r: number; g: number; b: number }>,
  width: number,
  height: number,
  k: "r" | "g" | "b",
): { diffs: number[]; dirs: Array<"sub" | "up" | "paeth"> } {
  const diffs: number[] = [];
  const dirs: Array<"sub" | "up" | "paeth"> = [];
  for (let y = 0; y < height; y++) {
    const rowStart = y * width;
    const rSub: number[] = [], rUp: number[] = [], rPaeth: number[] = [];
    let costSub = 0, costUp = 0, costPaeth = 0;
    for (let x = 0; x < width; x++) {
      const i = rowStart + x;
      const p = pixels[i][k];
      const a = x > 0 ? pixels[i - 1][k] : 0;
      const b = y > 0 ? pixels[i - width][k] : 0;
      const c = x > 0 && y > 0 ? pixels[i - width - 1][k] : 0;
      const dSub = p - a, dUp = p - b, dPaeth = p - paeth(a, b, c);
      rSub.push(dSub); rUp.push(dUp); rPaeth.push(dPaeth);
      costSub += Math.abs(dSub); costUp += Math.abs(dUp); costPaeth += Math.abs(dPaeth);
    }
    let best: "sub" | "up" | "paeth" = "sub";
    if (costUp < costSub && costUp <= costPaeth) best = "up";
    else if (costPaeth < costSub && costPaeth < costUp) best = "paeth";
    const arr = best === "sub" ? rSub : best === "up" ? rUp : rPaeth;
    dirs.push(best);
    for (const v of arr) diffs.push(v);
  }
  return { diffs, dirs };
}

/** 像素数组 → .tphoto-arith 文本 */
export function photoToPhotoArith(
  pixels: Array<{ r: number; g: number; b: number }>,
  width: number,
  height: number,
): string {
  if (pixels.length !== width * height) throw new Error("像素数量不匹配");
  const lines: string[] = [];
  lines.push("TPHOTO-ARITH 1");
  lines.push(`W ${width}`);
  lines.push(`H ${height}`);
  const chans = ["r", "g", "b"] as const;
  for (let c = 0; c < 3; c++) {
    const k = chans[c];
    const { diffs, dirs } = rowDiffBest(pixels, width, height, k);
    lines.push(`${CH_LABELS[c]} ${dirs.map((d) => DIR_CHAR[d]).join("")}`);
    // 频率表 + 算术编码
    const freqs = new Map<number, number>();
    for (const v of diffs) freqs.set(v, (freqs.get(v) ?? 0) + 1);
    const model = buildModel(freqs);
    const code = arithEncode(diffs as any, model);
    lines.push(`C ${diffs.length}`);
    for (const [s, cnt] of [...freqs.entries()].sort((a, b) => a[0] - b[0])) lines.push(`${s} ${cnt}`);
    for (let i = 0; i < code.length; i += PER_LINE) lines.push(code.slice(i, i + PER_LINE));
  }
  return lines.join("\n");
}

/** 解析 .tphoto-arith → 每通道差分 + 每行方向 + 频率模型 */
function parseArith(text: string): {
  width: number; height: number;
  chans: Array<{ dirs: Array<"sub" | "up" | "paeth">; syms: number[]; model?: ProbModel; code: string }>;
} {
  const trimmed = text.trim();
  const lines = trimmed.split(/\r?\n/);
  const header = lines[0].trim().split(/\s+/);
  if (header[0] !== "TPHOTO-ARITH") throw new Error("不是 .tphoto-arith 文件");
  if (Number(header[1]) !== 1) throw new Error("版本不支持");
  const wLine = lines.find((l) => l.trim().startsWith("W "))!;
  const hLine = lines.find((l) => l.trim().startsWith("H "))!;
  const width = Number(wLine.trim().slice(2));
  const height = Number(hLine.trim().slice(2));
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    throw new Error(`非法尺寸: ${width}×${height}`);
  }

  const chans: Array<{ dirs: Array<"sub" | "up" | "paeth">; syms: number[]; model?: ProbModel; code: string }> = [];
  let cur = -1;
  let curDirs: Array<"sub" | "up" | "paeth"> = [];
  let curCount = 0;
  let curFreqs: number[] = [];
  let readingFreqs = false;
  let curCode = "";
  for (const l of lines.slice(3)) {
    const t = l.trim();
    const m = t.match(/^(R|G|B)\s+(.+)$/i);
    if (m) {
      // 切块
      if (cur >= 0) {
        chans.push({ dirs: curDirs, syms: curFreqs, code: curCode });
      }
      const ci = CH_LABELS.indexOf(m[1].toUpperCase() as any);
      const stream = m[2].replace(/[^Tt01]/g, "");
      if (stream.length !== height) throw new Error(`方向流长度 ${stream.length} != 行数 ${height}`);
      cur = ci;
      curDirs = [...stream].map((ch) => CHAR_DIR[ch]);
      curCount = 0;
      curFreqs = [];
      readingFreqs = false;
      curCode = "";
      continue;
    }
    if (cur < 0) continue;
    const cm = t.match(/^C\s+(\d+)$/);
    if (cm) { curCount = Number(cm[1]); curFreqs = []; readingFreqs = true; continue; }
    if (readingFreqs) {
      const fm = t.match(/^(-?\d+)\s+(\d+)$/);
      if (fm) { curFreqs.push(Number(fm[1]), Number(fm[2])); continue; }
      // 频率读完，进入编码流
      readingFreqs = false;
      if (/^[Tt01]+$/.test(t)) curCode += t;
      continue;
    }
    if (/^[Tt01]+$/.test(t)) curCode += t;
  }
  if (cur >= 0) {
    chans.push({ dirs: curDirs, syms: curFreqs, code: curCode });
  }
  if (chans.length !== 3) throw new Error(`通道数 ${chans.length} != 3`);
  // 构建模型（curFreqs = [sym,count,sym,count...]）
  for (const ch of chans) {
    const m = new Map<number, number>();
    for (let i = 0; i < ch.syms.length; i += 2) m.set(ch.syms[i], ch.syms[i + 1]);
    ch.model = buildModel(m);
  }
  return { width, height, chans };
}

/** .tphoto-arith 文本 → 像素数组 */
export function photoArithToPhoto(text: string): {
  pixels: Array<{ r: number; g: number; b: number }>;
  meta: { width: number; height: number; count: number };
} {
  const { width, height, chans } = parseArith(text);
  const pxCount = width * height;
  // 每通道：按方向流还原差分
  const channels: number[][] = [[], [], []];
  for (let c = 0; c < 3; c++) {
    const ch = chans[c];
    const diffs = arithDecode(ch.code, ch.model!, pxCount) as unknown as number[];
    const out: number[] = new Array(pxCount);
    for (let i = 0; i < pxCount; i++) {
      const y = Math.floor(i / width);
      const x = i % width;
      const dir = ch.dirs[y];
      const v = diffs[i];
      if (dir === "sub") {
        out[i] = v + (x > 0 ? out[i - 1] : 0);
      } else if (dir === "up") {
        out[i] = v + (i >= width ? out[i - width] : 0);
      } else { // paeth
        const a = x > 0 ? out[i - 1] : 0;
        const b = i >= width ? out[i - width] : 0;
        const c2 = x > 0 && i >= width ? out[i - width - 1] : 0;
        out[i] = v + paeth(a, b, c2);
      }
    }
    channels[c] = out;
  }
  const pixels: Array<{ r: number; g: number; b: number }> = new Array(pxCount);
  for (let i = 0; i < pxCount; i++) pixels[i] = { r: channels[0][i], g: channels[1][i], b: channels[2][i] };
  return { pixels, meta: { width, height, count: pxCount } };
}
