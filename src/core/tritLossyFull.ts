/**
 * TritLossyFull —— 三进制渐进有损压缩·原生量级截断版（.tphoto-lossy2-full）
 *
 * 待办（discussion-log 第 67 场）：verify91 验证"原生量级截断"能打开 4:2:0 翻译天花板。
 * 4:2:0 色度抽样是"拿着二进制翻译成三进制"（JPEG/WebP 照搬、空间上砍分辨率），
 * 有不可逆质量上限（UI 高频纹理 ~25.9dB / 照片 ~38.8dB）。
 * 三进制原生路径 = **不砍空间、砍量级**：色度每像素全分辨率保留，
 * 按平衡三进制量级分层把低位 trit 置 0（=空），0 越多熵编码自动越省。
 *
 * 与 tritLossy2Prg（.tphoto-lossy2-prg，翻译 4:2:0）的区别：
 * - 无 chromaDownsample / chromaUpsample：Y/Cb/Cr 三通道全部 W×H 全分辨率
 * - 量级截断 = 像素域 round(v/cg)*cg（= 平衡三进制低位 log3(cg) 个 trit 置 0）
 * - finalRgb=true 时末级切 RGB 残差无损兜底（YUV 整数变换自身也有舍入天花板，
 *   末级 RGB 残差 → 真正无天花板，99dB）
 *
 * 文件格式（.tphoto-lossy2-full / .tphoto-lossy2-fullr，文本可读）：
 *   TPHOTO-LOSSY2FULL 1          （finalRgb=false）
 *   TPHOTO-LOSSY2FULLR 1         （finalRgb=true）
 *   W <宽> / H <高> / L <级数>
 *   G0 <累计粒度> / Y <Y方向流+残差块> / CB / CR   （前 nLevels-1 级走 YUV）
 *   G末级 / R / G / B            （finalRgb=true 时末级 RGB 残差）
 *
 * verify91 数据（UI 高频纹理 / 远程桌面主场景）：
 *   A 翻译 4:2:0：0.809b/px→25.9dB 卡死（末级 2.041→25.9dB）
 *   B 原生量级截断：L0 0.684b/px→32.3dB（体积更小质量更高！）→ L3 2.236→51.4dB
 *   C 完整版：L3 2.381→99.9dB 无天花板；统治点：B 花 A 的 34% 体积已达 A 极限质量
 */

import { buildModel, arithEncode, arithDecode } from "./tritArith.js";
import { bestPerRowResidual, residualToPixels } from "./tritLossy.js";
import { rgbToYuv, yuvToRgb } from "./tritLossyYuv.js";

const PER_LINE = 81;

/** 单通道（一维数组）→ 逐行最优预测残差 + 算术编码 */
function encodeChanArr(arr: number[], W: number, H: number): { lines: string[]; resChans: number[]; dirs: number[] } {
  const single = arr.map((v) => ({ r: v, g: 0, b: 0 }));
  const { chans, dirs } = bestPerRowResidual(single, W, H);
  const dirStr = dirs.map((d) => (d === 0 ? "T" : d === 1 ? "0" : "1")).join("");
  const freqs = new Map<number, number>();
  for (const v of chans[0]) freqs.set(v, (freqs.get(v) ?? 0) + 1);
  const model = buildModel(freqs);
  const code = arithEncode(chans[0] as any, model);
  const lines: string[] = [];
  lines.push("D " + dirStr);
  lines.push(`C ${arr.length}`);
  lines.push(`N ${model.syms.length}`);
  for (const s of model.syms) lines.push(`${s} ${freqs.get(s)}`);
  for (let i = 0; i < code.length; i += PER_LINE) lines.push(code.slice(i, i + PER_LINE));
  return { lines, resChans: chans[0], dirs };
}

/** 解析单通道块 → 还原值数组 */
function decodeChanArr(lines: string[], startIdx: number, W: number, H: number): { arr: number[]; nextIdx: number } {
  let i = startIdx;
  if (i >= lines.length || !lines[i].trim().startsWith("D ")) throw new Error("缺 D 行");
  const dirStr = lines[i].trim().slice(2);
  i++;
  if (i >= lines.length || !lines[i].trim().startsWith("C ")) throw new Error("缺 C 行");
  const count = Number(lines[i].trim().slice(2));
  i++;
  if (i >= lines.length || !lines[i].trim().startsWith("N ")) throw new Error("缺 N 行");
  const symCount = Number(lines[i].trim().slice(2));
  i++;
  const freqs = new Map<number, number>();
  for (let k = 0; k < symCount; k++) {
    if (i >= lines.length) throw new Error("缺符号频率行");
    const parts = lines[i].trim().split(/\s+/);
    freqs.set(Number(parts[0]), Number(parts[1]));
    i++;
  }
  let code = "";
  while (i < lines.length && !lines[i].trim().startsWith("D ") && !lines[i].trim().startsWith("G") && !lines[i].trim().startsWith("C ") && !/^(Y|CB|CR|R|G|B)$/.test(lines[i].trim())) {
    const t = lines[i].trim();
    if (/^[Tt01]+$/.test(t)) code += t;
    i++;
  }
  const model = buildModel(freqs);
  const res = arithDecode(code, model, count) as unknown as number[];
  const dirs: number[] = [];
  for (let y = 0; y < H; y++) dirs.push(dirStr[y] === "T" ? 0 : dirStr[y] === "0" ? 1 : 2);
  const recon = residualToPixels([res as unknown as number[], [], []], dirs, W, H);
  const arr = recon.map((p) => p.r);
  return { arr, nextIdx: i };
}

export interface FullPrgZeroStats {
  cg: number;
  zY: number;
  zCb: number;
  zCr: number;
}

/**
 * 像素数组 → .tphoto-lossy2-full 文本（原生量级截断，全分辨率色度）
 * @param cums 目标累计粒度数组（严格递减，末级 1=无损）
 * @param finalRgb true = 末级切 RGB 残差无损（方案 C，完全无天花板）；
 *                 false = 全部走 YUV 量级截断（方案 B，YUV 整数舍入有 ~51dB 上限）
 */
export function photoToLossy2FullPrg(
  pixels: Array<{ r: number; g: number; b: number }>,
  width: number,
  height: number,
  cums: number[],
  finalRgb = false,
): { text: string; zeroStats: FullPrgZeroStats[] } {
  if (pixels.length !== width * height) throw new Error("像素数量不匹配");
  if (!cums.length) throw new Error("至少一级");
  for (let i = 1; i < cums.length; i++) {
    if (!(cums[i] < cums[i - 1])) throw new Error(`累计粒度必须严格递减: ${cums.join(",")}`);
  }
  const pxCount = pixels.length;
  const nLevels = cums.length;

  const lines: string[] = [];
  lines.push(finalRgb ? "TPHOTO-LOSSY2FULLR 1" : "TPHOTO-LOSSY2FULL 1");
  lines.push(`W ${width}`);
  lines.push(`H ${height}`);
  lines.push(`L ${nLevels}`);

  let prevRecon: Array<{ y: number; cb: number; cr: number }> = new Array(pxCount).fill(0).map(() => ({ y: 0, cb: 128, cr: 128 }));
  const zeroStats: FullPrgZeroStats[] = [];

  const yuvLevels = finalRgb ? nLevels - 1 : nLevels;
  for (let lv = 0; lv < yuvLevels; lv++) {
    const cg = cums[lv];
    // 目标：像素域量化到累计粒度 cg（= 平衡三进制低位 log3(cg) 个 trit 置 0）
    const targetPx = pixels.map((p) => ({
      r: Math.round(p.r / cg) * cg,
      g: Math.round(p.g / cg) * cg,
      b: Math.round(p.b / cg) * cg,
    }));
    const targetYuv = rgbToYuv(targetPx);

    const yArr = new Array(pxCount);
    const cbArr = new Array(pxCount);
    const crArr = new Array(pxCount);
    for (let i = 0; i < pxCount; i++) {
      yArr[i] = targetYuv[i].y - prevRecon[i].y;
      cbArr[i] = targetYuv[i].cb - prevRecon[i].cb;
      crArr[i] = targetYuv[i].cr - prevRecon[i].cr;
    }

    const yRes = encodeChanArr(yArr, width, height);
    const cbRes = encodeChanArr(cbArr, width, height);
    const crRes = encodeChanArr(crArr, width, height);

    lines.push(`G${lv} ${cg}`);
    lines.push("Y");
    lines.push(...yRes.lines);
    lines.push("CB");
    lines.push(...cbRes.lines);
    lines.push("CR");
    lines.push(...crRes.lines);

    // 0=空 统计（残差里 0 的占比）
    zeroStats.push({
      cg,
      zY: yArr.filter((v) => v === 0).length / pxCount,
      zCb: cbArr.filter((v) => v === 0).length / pxCount,
      zCr: crArr.filter((v) => v === 0).length / pxCount,
    });

    for (let i = 0; i < pxCount; i++) {
      prevRecon[i].y += yArr[i];
      prevRecon[i].cb += cbArr[i];
      prevRecon[i].cr += crArr[i];
    }
  }

  // 末级（finalRgb）：RGB 残差无损兜底
  if (finalRgb) {
    const lv = nLevels - 1;
    const cg = cums[lv];
    const prevRgb = yuvToRgb(prevRecon);
    const rArr = new Array(pxCount), gArr = new Array(pxCount), bArr = new Array(pxCount);
    for (let i = 0; i < pxCount; i++) {
      rArr[i] = pixels[i].r - prevRgb[i].r;
      gArr[i] = pixels[i].g - prevRgb[i].g;
      bArr[i] = pixels[i].b - prevRgb[i].b;
    }
    const rRes = encodeChanArr(rArr, width, height);
    const gRes = encodeChanArr(gArr, width, height);
    const bRes = encodeChanArr(bArr, width, height);
    lines.push(`G${lv} ${cg}`);
    lines.push("R");
    lines.push(...rRes.lines);
    lines.push("G");
    lines.push(...gRes.lines);
    lines.push("B");
    lines.push(...bRes.lines);
    zeroStats.push({
      cg,
      zY: rArr.filter((v) => v === 0).length / pxCount,
      zCb: gArr.filter((v) => v === 0).length / pxCount,
      zCr: bArr.filter((v) => v === 0).length / pxCount,
    });
  }

  return { text: lines.join("\n"), zeroStats };
}

/** .tphoto-lossy2-full 文本 → 像素数组（解码到指定级） */
export function lossy2FullPrgToPhoto(text: string, level: number): {
  pixels: Array<{ r: number; g: number; b: number }>;
  cumGran: number;
  meta: { width: number; height: number; count: number; levels: number };
} {
  const trimmed = text.trim();
  const lines = trimmed.split(/\r?\n/);
  const header = lines[0].trim().split(/\s+/);
  if (!/^TPHOTO-LOSSY2FULL/.test(header[0])) throw new Error("不是 .tphoto-lossy2-full 文件");
  const isRgb = header[0] === "TPHOTO-LOSSY2FULLR";
  if (Number(header[1]) !== 1) throw new Error("版本不支持");

  const wLine = lines.find((l) => l.trim().startsWith("W "))!;
  const hLine = lines.find((l) => l.trim().startsWith("H "))!;
  const lLine = lines.find((l) => l.trim().startsWith("L "))!;
  const width = Number(wLine.trim().slice(2));
  const height = Number(hLine.trim().slice(2));
  const nLevels = Number(lLine.trim().slice(2));
  if (level < 0 || level >= nLevels) throw new Error(`级别越界: ${level} (0..${nLevels - 1})`);

  const pxCount = width * height;
  const prevRecon: Array<{ y: number; cb: number; cr: number }> = new Array(pxCount).fill(0).map(() => ({ y: 0, cb: 128, cr: 128 }));
  let cumGran = 1;

  const yuvLevels = isRgb ? nLevels - 1 : nLevels;
  let i = 3; // 跳过头
  for (let lv = 0; lv < Math.min(level + 1, yuvLevels); lv++) {
    while (i < lines.length && !lines[i].trim().startsWith(`G${lv} `)) i++;
    if (i >= lines.length) throw new Error(`缺 G${lv} 行`);
    cumGran = Number(lines[i].trim().slice(2));
    i++;
    while (i < lines.length && lines[i].trim() !== "Y") i++;
    i++;
    const yR = decodeChanArr(lines, i, width, height);
    i = yR.nextIdx;
    while (i < lines.length && lines[i].trim() !== "CB") i++;
    i++;
    const cbR = decodeChanArr(lines, i, width, height);
    i = cbR.nextIdx;
    while (i < lines.length && lines[i].trim() !== "CR") i++;
    i++;
    const crR = decodeChanArr(lines, i, width, height);
    i = crR.nextIdx;

    for (let j = 0; j < pxCount; j++) {
      prevRecon[j].y += yR.arr[j];
      prevRecon[j].cb += cbR.arr[j];
      prevRecon[j].cr += crR.arr[j];
    }
  }

  if (isRgb && level >= yuvLevels) {
    // 末级 RGB 残差
    let prevRgb = yuvToRgb(prevRecon);
    const lv = nLevels - 1;
    while (i < lines.length && !lines[i].trim().startsWith(`G${lv} `)) i++;
    if (i >= lines.length) throw new Error(`缺 G${lv} 行`);
    cumGran = Number(lines[i].trim().slice(2));
    i++;
    while (i < lines.length && lines[i].trim() !== "R") i++;
    i++;
    const rR = decodeChanArr(lines, i, width, height);
    i = rR.nextIdx;
    while (i < lines.length && lines[i].trim() !== "G") i++;
    i++;
    const gR = decodeChanArr(lines, i, width, height);
    i = gR.nextIdx;
    while (i < lines.length && lines[i].trim() !== "B") i++;
    i++;
    const bR = decodeChanArr(lines, i, width, height);
    i = bR.nextIdx;
    prevRgb = prevRgb.map((p, j) => ({
      r: Math.max(0, Math.min(255, p.r + rR.arr[j])),
      g: Math.max(0, Math.min(255, p.g + gR.arr[j])),
      b: Math.max(0, Math.min(255, p.b + bR.arr[j])),
    }));
    return { pixels: prevRgb, cumGran, meta: { width, height, count: pxCount, levels: nLevels } };
  }

  const pixels = yuvToRgb(prevRecon);
  return { pixels, cumGran, meta: { width, height, count: pxCount, levels: nLevels } };
}
