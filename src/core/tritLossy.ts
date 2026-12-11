/**
 * TritLossy —— 三进制有损压缩（.tphoto-lossy，对标 WebP 赛道）
 *
 * 待办（discussion-log 第 58 场）：把 verify77 极限版固化成真实格式。
 * 背景：PNG 是无损赛道（有信息论下界卡死，verify74 已打平 0.99×）；WebP/JPEG
 * 是有损赛道（没有下界卡着，空间大）。verify77 率失真曲线实测：三进制极限
 * （逐行最优预测+三进制算术编码）全档不劣、中低质量反超 0.78~0.96×——但那是
 * 理想模拟（未算方向流成本、未消除 token 开销）。本模块把它固化成真实格式。
 *
 * 设计（原生三进制）：
 * - **量化**：对称量化 round(v/G)*G，量化粒度 G 存文件头（7 bit）
 * - **预测**：逐行最优预测——每行在 Sub/Up/Paeth 中选残差 L1 代价最小的
 *   （三通道共用方向），方向流 1 trit/行存文件头
 * - **熵编码**：三通道残差分别用三进制算术编码（tritArith），**无 LZ77 token
 *   结构开销**——这正是 verify77 极限版反超二进制的原因
 *
 * 与 verify74 极限版的关键区别（更诚实）：
 * - 方向流成本计入（verify77 模拟时免费了，每行 1 trit）
 * - 频率表成本计入（算术编码是静态模型，需要带表）
 *
 * 文件格式（.tphoto-lossy，文本可读）：
 *   TPHOTO-LOSSY 1
 *   W <宽>
 *   H <高>
 *   G <量化粒度>
 *   D <方向流 trit 串>        ← H 个 trit（sub='T' up='0' paeth='1'）
 *   C0 <残差符号数>
 *   <sym count 频率行 ×symCount>
 *   <算术编码流折行>
 *   C1 ...
 *   C2 ...
 */

import { buildModel, arithEncode, arithDecode } from "./tritArith.js";

const PER_LINE = 81;
const CH_LABELS = ["R", "G", "B"] as const;
/** 方向 trit 映射：sub='T'(0), up='0'(1), paeth='1'(2) */
const DIR_CHAR = ["T", "0", "1"] as const;

/** Paeth 预测器 */
function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

/** 对称量化：round(v/G)*G */
export function quantizePx(
  pixels: Array<{ r: number; g: number; b: number }>,
  G: number,
): Array<{ r: number; g: number; b: number }> {
  return pixels.map((p) => ({
    r: Math.round(p.r / G) * G,
    g: Math.round(p.g / G) * G,
    b: Math.round(p.b / G) * G,
  }));
}

/** 像素数组 → 每行最优预测的残差 + 方向数组 */
export function bestPerRowResidual(
  pixels: Array<{ r: number; g: number; b: number }>,
  width: number,
  height: number,
): { chans: Array<number[]>; dirs: number[] } {
  const chans: number[][] = [[], [], []];
  const dirs: number[] = [];
  const keys = ["r", "g", "b"] as const;
  for (let y = 0; y < height; y++) {
    const rowCosts = { sub: 0, up: 0, paeth: 0 };
    const rowRes: { sub: number[]; up: number[]; paeth: number[] } = { sub: [], up: [], paeth: [] };
    for (let x = 0; x < width; x++) {
      const idx = y * width + x;
      const p = pixels[idx];
      const a = x > 0 ? pixels[idx - 1] : null;
      const b = y > 0 ? pixels[idx - width] : null;
      const c = x > 0 && y > 0 ? pixels[idx - width - 1] : null;
      for (const k of keys) {
        const av = a ? a[k] : 0, bv = b ? b[k] : 0, cv = c ? c[k] : 0;
        const rs = p[k] - av, ru = p[k] - bv, rp = p[k] - paeth(av, bv, cv);
        rowRes.sub.push(rs); rowRes.up.push(ru); rowRes.paeth.push(rp);
        rowCosts.sub += Math.abs(rs); rowCosts.up += Math.abs(ru); rowCosts.paeth += Math.abs(rp);
      }
    }
    const best = rowCosts.sub <= rowCosts.up && rowCosts.sub <= rowCosts.paeth ? 0
      : rowCosts.up <= rowCosts.paeth ? 1 : 2;
    dirs.push(best);
    const arr = best === 0 ? rowRes.sub : best === 1 ? rowRes.up : rowRes.paeth;
    for (let x = 0; x < width; x++) {
      chans[0].push(arr[x * 3]); chans[1].push(arr[x * 3 + 1]); chans[2].push(arr[x * 3 + 2]);
    }
  }
  return { chans, dirs };
}

/** 残差 + 方向数组 → 像素数组（逆预测） */
export function residualToPixels(
  chans: Array<number[]>,
  dirs: number[],
  width: number,
  height: number,
): Array<{ r: number; g: number; b: number }> {
  const pxCount = width * height;
  const pixels: Array<{ r: number; g: number; b: number }> = new Array(pxCount);
  const keys = ["r", "g", "b"] as const;
  for (let y = 0; y < height; y++) {
    const dir = dirs[y];
    for (let x = 0; x < width; x++) {
      const idx = y * width + x;
      const px: { r: number; g: number; b: number } = { r: 0, g: 0, b: 0 };
      for (let c = 0; c < 3; c++) {
        const k = keys[c];
        const res = chans[c][idx];
        if (dir === 0) { // sub：左邻
          px[k] = res + (x > 0 ? pixels[idx - 1][k] : 0);
        } else if (dir === 1) { // up：上邻
          px[k] = res + (y > 0 ? pixels[idx - width][k] : 0);
        } else { // paeth：三邻
          const a = x > 0 ? pixels[idx - 1][k] : 0;
          const b = y > 0 ? pixels[idx - width][k] : 0;
          const c2 = x > 0 && y > 0 ? pixels[idx - width - 1][k] : 0;
          px[k] = res + paeth(a, b, c2);
        }
      }
      pixels[idx] = px;
    }
  }
  return pixels;
}

/** 残差流 → 频率表行 + 算术编码流文本 */
function encodeChan(arr: number[]): string[] {
  const freqs = new Map<number, number>();
  for (const v of arr) freqs.set(v, (freqs.get(v) ?? 0) + 1);
  const model = buildModel(freqs);
  const code = arithEncode(arr as any, model);
  const lines: string[] = [];
  lines.push(`C ${arr.length}`);
  lines.push(`N ${model.syms.length}`);
  for (const s of model.syms) lines.push(`${s} ${freqs.get(s)}`);
  for (let i = 0; i < code.length; i += PER_LINE) lines.push(code.slice(i, i + PER_LINE));
  return lines;
}

/** 解析通道块 → 残差数组 */
function decodeChan(lines: string[], startIdx: number): { arr: number[]; nextIdx: number } {
  let i = startIdx;
  if (i >= lines.length || !lines[i].startsWith("C ")) throw new Error("缺 C 行");
  const count = Number(lines[i].slice(2).trim());
  i++;
  if (i >= lines.length || !lines[i].startsWith("N ")) throw new Error("缺 N 行");
  const symCount = Number(lines[i].slice(2).trim());
  i++;
  const freqs = new Map<number, number>();
  for (let k = 0; k < symCount; k++) {
    const parts = lines[i].split(/\s+/);
    freqs.set(Number(parts[0]), Number(parts[1]));
    i++;
  }
  let code = "";
  while (i < lines.length && !/^C\s+\d+$/.test(lines[i]) && !/^[RGB]$/.test(lines[i].trim())) {
    const t = lines[i].trim();
    if (/^[Tt01]+$/.test(t)) code += t;
    i++;
  }
  const model = buildModel(freqs);
  const arr = arithDecode(code, model, count) as unknown as number[];
  return { arr, nextIdx: i };
}

/**
 * 像素数组 → .tphoto-lossy 文本
 * @param G 量化粒度（越大越压缩，PSNR 越低）
 */
export function photoToLossy(
  pixels: Array<{ r: number; g: number; b: number }>,
  width: number,
  height: number,
  G: number,
): string {
  if (pixels.length !== width * height) throw new Error("像素数量不匹配");
  if (!Number.isInteger(G) || G <= 0) throw new Error(`非法量化粒度: ${G}`);
  const q = quantizePx(pixels, G);
  const { chans, dirs } = bestPerRowResidual(q, width, height);
  const dirStr = dirs.map((d) => DIR_CHAR[d]).join("");
  const lines: string[] = [];
  lines.push("TPHOTO-LOSSY 1");
  lines.push(`W ${width}`);
  lines.push(`H ${height}`);
  lines.push(`G ${G}`);
  lines.push("D");
  for (let i = 0; i < dirStr.length; i += PER_LINE) lines.push(dirStr.slice(i, i + PER_LINE));
  for (let c = 0; c < 3; c++) {
    lines.push(CH_LABELS[c]);
    lines.push(...encodeChan(chans[c]));
  }
  return lines.join("\n");
}

/**
 * .tphoto-lossy 文本 → 像素数组（量化像素，非原像素）
 * 返回量化像素 + 量化粒度 G + 实际像素数组（若 G=1 则无损）
 */
export function lossyToPhoto(text: string): {
  pixels: Array<{ r: number; g: number; b: number }>;
  G: number;
  meta: { width: number; height: number; count: number };
} {
  const trimmed = text.trim();
  const lines = trimmed.split(/\r?\n/);
  const header = lines[0].trim().split(/\s+/);
  if (header[0] !== "TPHOTO-LOSSY") throw new Error("不是 .tphoto-lossy 文件");
  if (Number(header[1]) !== 1) throw new Error("版本不支持");

  const wLine = lines.find((l) => l.trim().startsWith("W "))!;
  const hLine = lines.find((l) => l.trim().startsWith("H "))!;
  const gLine = lines.find((l) => l.trim().startsWith("G "))!;
  const width = Number(wLine.trim().slice(2));
  const height = Number(hLine.trim().slice(2));
  const G = Number(gLine.trim().slice(2));
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    throw new Error(`非法尺寸: ${width}×${height}`);
  }

  // 解析方向流
  const dIdx = lines.findIndex((l) => l.trim() === "D");
  if (dIdx < 0) throw new Error("缺 D 行");
  let dirStr = "";
  let i = dIdx + 1;
  while (i < lines.length && !/^[RGB]$/.test(lines[i].trim())) {
    const t = lines[i].trim();
    if (/^[Tt01]+$/.test(t)) dirStr += t;
    i++;
  }
  if (dirStr.length < height) throw new Error(`方向流不足: ${dirStr.length} < ${height}`);
  const dirs = [];
  for (let y = 0; y < height; y++) dirs.push(dirStr[y] === "T" ? 0 : dirStr[y] === "0" ? 1 : 2);

  // 解析三通道残差
  const chans: number[][] = [];
  for (let c = 0; c < 3; c++) {
    const label = CH_LABELS[c];
    while (i < lines.length && lines[i].trim() !== label) i++;
    if (i >= lines.length) throw new Error(`缺 ${label} 块`);
    i++;
    const r = decodeChan(lines, i);
    chans.push(r.arr);
    i = r.nextIdx;
  }

  const pixels = residualToPixels(chans, dirs, width, height);
  return { pixels, G, meta: { width, height, count: width * height } };
}

export interface LossyInspect {
  width: number;
  height: number;
  G: number;
  dirTrits: number;
  perChannel: Array<{ label: string; symCount: number; codeTrits: number; tableChars: number }>;
}

/** 解析 .tphoto-lossy 统计信息 */
export function inspectLossy(text: string): LossyInspect {
  const trimmed = text.trim();
  const lines = trimmed.split(/\r?\n/);
  const gLine = lines.find((l) => l.trim().startsWith("G "))!;
  const wLine = lines.find((l) => l.trim().startsWith("W "))!;
  const hLine = lines.find((l) => l.trim().startsWith("H "))!;
  const G = Number(gLine.trim().slice(2));
  const width = Number(wLine.trim().slice(2));
  const height = Number(hLine.trim().slice(2));

  const dIdx = lines.findIndex((l) => l.trim() === "D");
  let dirTrits = 0;
  let i = dIdx + 1;
  while (i < lines.length && !/^[RGB]$/.test(lines[i].trim())) {
    const t = lines[i].trim();
    if (/^[Tt01]+$/.test(t)) dirTrits += t.length;
    i++;
  }
  const perChannel: LossyInspect["perChannel"] = [];
  for (let c = 0; c < 3; c++) {
    const label = CH_LABELS[c];
    while (i < lines.length && lines[i].trim() !== label) i++;
    i++;
    if (i >= lines.length || !lines[i].startsWith("C ")) throw new Error(`缺 ${label} C 行`);
    i++;
    if (i >= lines.length || !lines[i].startsWith("N ")) throw new Error(`缺 ${label} N 行`);
    const symCount = Number(lines[i].slice(2).trim());
    i++;
    let tableChars = 0;
    for (let k = 0; k < symCount; k++) { tableChars += lines[i].length; i++; }
    let codeTrits = 0;
    while (i < lines.length && !/^C\s+\d+$/.test(lines[i]) && !/^[RGB]$/.test(lines[i].trim())) {
      const t = lines[i].trim();
      if (/^[Tt01]+$/.test(t)) codeTrits += t.length;
      i++;
    }
    perChannel.push({ label, symCount, codeTrits, tableChars });
  }
  return { width, height, G, dirTrits, perChannel };
}
