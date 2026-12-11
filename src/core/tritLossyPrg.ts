/**
 * TritLossyPrg —— 三进制渐进有损压缩（.tphoto-lossy-prg）
 *
 * 待办（discussion-log 第 59 场）：有损 + 渐进结合（先粗图后清晰，低带宽场景）。
 * 背景：verify71 三态金字塔有 SNR 渐进（L0 粗图 30dB + 逐级细化），verify78
 * .tphoto-lossy 有损反超二进制。本模块合并两者：**有损渐进**——先传粗图，再传
 * 细节逐级细化，每级都有清晰度收益，带宽够就传到底到目标质量。
 *
 * 设计（原生三进制）：
 * - 分级量化：目标像素值，逐级细化的量化粒度递减 G0 > G1 > ... > Gk
 *   L0：量化到 G0 的粗图（30dB 级，小体积）
 *   L1：残差 = 原值 - L0 还原值，量化到 G1 细化
 *   Lk：残差继续量化到 Gk，逼近目标质量
 * - 每级存法：残差像素 → 逐行最优预测 + 三通道算术编码（复用 .tphoto-lossy 核心）
 * - 无 LZ77 token 开销（有损场景第一杀手，见第 59 场）
 *
 * 关键（像素域渐进，避免差分域累积误差——第 51 场教训）：
 *   每级还原 = 已还原的前级 + 本级残差；量化在"累计像素"上做，不累积漂移。
 *
 * 文件格式（.tphoto-lossy-prg，文本可读）：
 *   TPHOTO-LOSSYPRG 1
 *   W <宽>
 *   H <高>
 *   L <级数>
 *   G0 <粒度> <每通道：C/N/频率表/编码流>   ← L0 粗图
 *   G1 <粒度> <每通道：C/N/频率表/编码流>   ← L1 细化残差
 *   ...
 *   注意：每级"粒度 G"是该级量化到目标值的步长，逐级减小。
 */

import { photoToLossy, lossyToPhoto, quantizePx, bestPerRowResidual } from "./tritLossy.js";
import { buildModel, arithEncode, arithDecode } from "./tritArith.js";

const PER_LINE = 81;
const CH_LABELS = ["R", "G", "B"] as const;

/** Paeth 预测器（复用 tritLossy 逻辑） */
function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

/** 单通道残差 → 算术编码文本块（含频率表） */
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

/** 解析单通道块 → 残差数组 */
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
  while (i < lines.length && !/^G\d+\s+\d+$/.test(lines[i].trim()) && !/^C\s+\d+$/.test(lines[i].trim()) && !/^[RGB]$/.test(lines[i].trim())) {
    const t = lines[i].trim();
    if (/^[Tt01]+$/.test(t)) code += t;
    i++;
  }
  const model = buildModel(freqs);
  const arr = arithDecode(code, model, count) as unknown as number[];
  return { arr, nextIdx: i };
}

/**
 * 像素数组 → .tphoto-lossy-prg 文本（分级有损渐进）
 * @param cums 每级**目标累计粒度**数组（严格递减：末级=1 无损，前面越大越粗）。
 *   例：[27, 9, 3, 1] = L0 粗图27 → L1 细化9 → L2 细化3 → L3 无损。
 *   每级残差 = 该级目标量化值 - 前级目标量化值（像素域，无累积漂移）。
 */
export function photoToLossyPrg(
  pixels: Array<{ r: number; g: number; b: number }>,
  width: number,
  height: number,
  cums: number[],
): string {
  if (pixels.length !== width * height) throw new Error("像素数量不匹配");
  if (!cums.length) throw new Error("至少一级");
  for (const g of cums) if (!Number.isInteger(g) || g <= 0) throw new Error(`非法粒度 ${g}`);
  // 严格递减校验（末级 1 = 无损，前面更大）
  for (let i = 1; i < cums.length; i++) {
    if (!(cums[i] < cums[i - 1])) throw new Error(`累计粒度必须严格递减: ${cums.join(",")}`);
  }
  const pxCount = pixels.length;
  const keys = ["r", "g", "b"] as const;
  const nLevels = cums.length;

  const lines: string[] = [];
  lines.push("TPHOTO-LOSSYPRG 1");
  lines.push(`W ${width}`);
  lines.push(`H ${height}`);
  lines.push(`L ${nLevels}`);

  // prevRecon = 上一级还原的像素（初始全 0）
  let prevRecon: Array<{ r: number; g: number; b: number }> = new Array(pxCount).fill({ r: 0, g: 0, b: 0 });

  for (let lv = 0; lv < nLevels; lv++) {
    const cg = cums[lv];
    // 本级目标 = 量化到累计粒度 cg
    const target = pixels.map((p) => ({ r: Math.round(p.r / cg) * cg, g: Math.round(p.g / cg) * cg, b: Math.round(p.b / cg) * cg }));
    // 残差 = 目标 - 前级还原（像素域，无累积漂移）
    const res = new Array(pxCount);
    for (let i = 0; i < pxCount; i++) {
      res[i] = {
        r: target[i].r - prevRecon[i].r,
        g: target[i].g - prevRecon[i].g,
        b: target[i].b - prevRecon[i].b,
      };
    }
    // 每级残差做逐行最优预测 + 三通道算术编码
    const { chans, dirs } = bestPerRowResidual(res, width, height);
    const dirStr = dirs.map((d) => (d === 0 ? "T" : d === 1 ? "0" : "1")).join("");
    lines.push(`G${lv} ${cg}`);
    lines.push("D");
    for (let i = 0; i < dirStr.length; i += PER_LINE) lines.push(dirStr.slice(i, i + PER_LINE));
    for (let c = 0; c < 3; c++) {
      lines.push(CH_LABELS[c]);
      lines.push(...encodeChan(chans[c]));
    }
    // 更新前级还原
    prevRecon = target;
  }
  return lines.join("\n");
}

/** 残差（chans + dirs）→ 像素（逆预测） */
function residualToPixels(chans: Array<number[]>, dirs: number[], width: number, height: number): Array<{ r: number; g: number; b: number }> {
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
        if (dir === 0) px[k] = res + (x > 0 ? pixels[idx - 1][k] : 0);
        else if (dir === 1) px[k] = res + (y > 0 ? pixels[idx - width][k] : 0);
        else {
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

/**
 * .tphoto-lossy-prg 文本 → 像素数组
 * @param level 要解码到的级数（0=只有 L0 粗图；全部级数=目标质量）
 * 返回该级还原的量化像素 + 累计粒度
 */
export function lossyPrgToPhoto(text: string, level: number): {
  pixels: Array<{ r: number; g: number; b: number }>;
  cumGran: number;
  meta: { width: number; height: number; count: number; levels: number };
} {
  const trimmed = text.trim();
  const lines = trimmed.split(/\r?\n/);
  const header = lines[0].trim().split(/\s+/);
  if (header[0] !== "TPHOTO-LOSSYPRG") throw new Error("不是 .tphoto-lossy-prg 文件");
  if (Number(header[1]) !== 1) throw new Error("版本不支持");

  const wLine = lines.find((l) => l.trim().startsWith("W "))!;
  const hLine = lines.find((l) => l.trim().startsWith("H "))!;
  const lLine = lines.find((l) => l.trim().startsWith("L "))!;
  const width = Number(wLine.trim().slice(2));
  const height = Number(hLine.trim().slice(2));
  const nLevels = Number(lLine.trim().slice(2));
  if (level < 0 || level >= nLevels) throw new Error(`级别越界: ${level} (0..${nLevels - 1})`);

  const pxCount = width * height;
  const keys = ["r", "g", "b"] as const;
  const prevRecon: Array<{ r: number; g: number; b: number }> = new Array(pxCount).fill({ r: 0, g: 0, b: 0 });
  let cumGran = 1;

  let i = 3; // 跳过 TPHOTO-LOSSYPRG/W/H/L
  for (let lv = 0; lv <= level; lv++) {
    // 找 G 行
    while (i < lines.length && !lines[i].trim().startsWith(`G${lv} `)) i++;
    if (i >= lines.length) throw new Error(`缺 G${lv} 行`);
    const cg = Number(lines[i].trim().slice(2));
    cumGran = cg; // G 行存的是累计粒度，直接取
    i++;
    // D 方向流
    while (i < lines.length && lines[i].trim() !== "D") i++;
    i++;
    let dirStr = "";
    while (i < lines.length && !/^[RGB]$/.test(lines[i].trim())) {
      const t = lines[i].trim();
      if (/^[Tt01]+$/.test(t)) dirStr += t;
      i++;
    }
    if (dirStr.length < height) throw new Error(`方向流不足 ${lv}: ${dirStr.length} < ${height}`);
    const dirs = [];
    for (let y = 0; y < height; y++) dirs.push(dirStr[y] === "T" ? 0 : dirStr[y] === "0" ? 1 : 2);
    // 三通道残差
    const chans: number[][] = [];
    for (let c = 0; c < 3; c++) {
      const label = CH_LABELS[c];
      while (i < lines.length && lines[i].trim() !== label) i++;
      if (i >= lines.length) throw new Error(`缺 ${label} 块 (L${lv})`);
      i++;
      const r = decodeChan(lines, i);
      chans.push(r.arr);
      i = r.nextIdx;
    }
    const resPixels = residualToPixels(chans, dirs, width, height);
    // prevRecon += resPixels
    for (let j = 0; j < pxCount; j++) {
      prevRecon[j] = {
        r: prevRecon[j].r + resPixels[j].r,
        g: prevRecon[j].g + resPixels[j].g,
        b: prevRecon[j].b + resPixels[j].b,
      };
    }
  }

  return { pixels: prevRecon, cumGran, meta: { width, height, count: pxCount, levels: nLevels } };
}

/** 统计各级信息 */
export function inspectLossyPrg(text: string): {
  width: number; height: number; levels: number; gran: number[];
  perLevel: Array<{ gran: number; dirTrits: number; codeTrits: number; tableChars: number }>;
} {
  const trimmed = text.trim();
  const lines = trimmed.split(/\r?\n/);
  const wLine = lines.find((l) => l.trim().startsWith("W "))!;
  const hLine = lines.find((l) => l.trim().startsWith("H "))!;
  const lLine = lines.find((l) => l.trim().startsWith("L "))!;
  const width = Number(wLine.trim().slice(2));
  const height = Number(hLine.trim().slice(2));
  const nLevels = Number(lLine.trim().slice(2));

  const gran: number[] = [];
  const perLevel: Array<{ gran: number; dirTrits: number; codeTrits: number; tableChars: number }> = [];
  for (let lv = 0; lv < nLevels; lv++) {
    const gIdx = lines.findIndex((l) => l.trim().startsWith(`G${lv} `));
    if (gIdx < 0) { gran.push(0); perLevel.push({ gran: 0, dirTrits: 0, codeTrits: 0, tableChars: 0 }); continue; }
    const g = Number(lines[gIdx].trim().slice(2));
    gran.push(g);
    let dirTrits = 0, codeTrits = 0, tableChars = 0;
    let i = gIdx + 1;
    while (i < lines.length && !lines[i].trim().startsWith("G") && !/^[RGB]$/.test(lines[i].trim())) {
      const t = lines[i].trim();
      if (t === "D") { i++; continue; }
      if (/^[Tt01]+$/.test(t)) dirTrits += t.length;
      i++;
    }
    // 通道块
    let channel = 0;
    while (i < lines.length && !lines[i].trim().startsWith("G") && channel < 3) {
      const t = lines[i].trim();
      if (/^[RGB]$/.test(t)) { channel++; i++; continue; }
      if (/^N\s+\d+$/.test(t)) {
        const sc = Number(t.slice(2));
        i++;
        for (let k = 0; k < sc; k++) { tableChars += lines[i].length; i++; }
        continue;
      }
      if (/^[Tt01]+$/.test(t)) codeTrits += t.length;
      i++;
    }
    perLevel.push({ gran: g, dirTrits, codeTrits, tableChars });
  }
  return { width, height, levels: nLevels, gran, perLevel };
}
