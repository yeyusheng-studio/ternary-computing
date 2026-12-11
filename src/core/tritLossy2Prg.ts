/**
 * TritLossy2Prg —— 三进制渐进有损压缩 + YCbCr 色度抽样（.tphoto-lossy2-prg）
 *
 * 待办（discussion-log 第 63 场）：三进制渐进 + YCbCr 合并成最终形态。
 * 把 verify79（.tphoto-lossy-prg 渐进）和 verify82（.tphoto-lossy2 YUV）合并：
 * 每级在 YUV 域做残差，Y 全分辨率 + Cb/Cr 4:2:0 色度抽样。
 *
 * 设计：
 * - **分级量化**：目标累计粒度严格递减（先粗后细，末级=1 无损，verify79 语义）
 * - **每级**：在 YUV 域计算残差 → 逐行最优预测 + 三通道算术编码
 *   - Y 全分辨率（W×H）
 *   - Cb/Cr 4:2:0 降采样（W/2×H/2）
 * - **色度降采样是"固定损失"**：G=1 时也无法恢复 4:2:0 的色度损失（verify82 已确认）
 *   所以末级无损是指"YUV 域的量化无损"，RGB 还原有 4:2:0 固有误差
 *
 * 文件格式（.tphoto-lossy2-prg，文本可读）：
 *   TPHOTO-LOSSY2PRG 1
 *   W <宽> / H <高> / L <级数>
 *   G0 <累计粒度> / YD <Y方向流> / Y <Y通道块> / CBD <方向流> / CB <色度块> / CRD / CR
 *   G1 ...（逐级）
 */

import { buildModel, arithEncode, arithDecode } from "./tritArith.js";
import { bestPerRowResidual, residualToPixels } from "./tritLossy.js";
import { rgbToYuv, yuvToRgb, chromaDownsample, chromaUpsample } from "./tritLossyYuv.js";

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
    const parts = lines[i].trim().split(/\s+/);
    freqs.set(Number(parts[0]), Number(parts[1]));
    i++;
  }
  let code = "";
  while (i < lines.length && !lines[i].trim().startsWith("D ") && !lines[i].trim().startsWith("G") && !lines[i].trim().startsWith("C ") && !/^(Y|CB|CR)$/.test(lines[i].trim())) {
    const t = lines[i].trim();
    if (/^[Tt01]+$/.test(t)) code += t;
    i++;
  }
  const model = buildModel(freqs);
  const res = arithDecode(code, model, count) as unknown as number[];
  const dirs = [];
  for (let y = 0; y < H; y++) dirs.push(dirStr[y] === "T" ? 0 : dirStr[y] === "0" ? 1 : 2);
  const recon = residualToPixels([res as unknown as number[], [], []], dirs, W, H);
  const arr = recon.map((p) => p.r);
  return { arr, nextIdx: i };
}

/**
 * 像素数组 → .tphoto-lossy2-prg 文本
 * @param cums 目标累计粒度数组（严格递减，末级 1=无损）
 * @param gyScale Y 通道粒度缩放（1 = 正常，越大越粗）
 */
export function photoToLossy2Prg(
  pixels: Array<{ r: number; g: number; b: number }>,
  width: number,
  height: number,
  cums: number[],
): string {
  if (pixels.length !== width * height) throw new Error("像素数量不匹配");
  if (!cums.length) throw new Error("至少一级");
  for (let i = 1; i < cums.length; i++) {
    if (!(cums[i] < cums[i - 1])) throw new Error(`累计粒度必须严格递减: ${cums.join(",")}`);
  }
  if (width % 2 !== 0 || height % 2 !== 0) throw new Error("4:2:0 需要偶数尺寸");
  const pxCount = pixels.length;
  const nLevels = cums.length;

  const lines: string[] = [];
  lines.push("TPHOTO-LOSSY2PRG 1");
  lines.push(`W ${width}`);
  lines.push(`H ${height}`);
  lines.push(`L ${nLevels}`);

  // 每级：在 YUV 域算残差（prevRecon 是 YUV 域的前级还原）
  // prevReconYuv: Array<{y,cb,cr}>，初始全 0
  let prevRecon: Array<{ y: number; cb: number; cr: number }> = new Array(pxCount).fill({ y: 0, cb: 128, cr: 128 });
  // 注意：色度 4:2:0 降采样后 Cb/Cr 只有 pxCount/4，用升采样填充 prevRecon

  for (let lv = 0; lv < nLevels; lv++) {
    const cg = cums[lv];
    // 当前级目标：RGB 像素量化到累计粒度 cg（像素域量化，然后转 YUV）
    const targetPx = pixels.map((p) => ({
      r: Math.round(p.r / cg) * cg,
      g: Math.round(p.g / cg) * cg,
      b: Math.round(p.b / cg) * cg,
    }));
    const targetYuv = rgbToYuv(targetPx);

    // Y 通道残差（全分辨率）：targetY - prevRecon.y
    const yArr = new Array(pxCount);
    for (let i = 0; i < pxCount; i++) yArr[i] = targetYuv[i].y - prevRecon[i].y;

    // 色度残差（4:2:0）：targetCb - prevReconCb
    const cbDown = chromaDownsample(targetYuv, width, height, "cb");
    const crDown = chromaDownsample(targetYuv, width, height, "cr");
    const prevCbUp = prevRecon.map((p) => p.cb);
    const prevCrUp = prevRecon.map((p) => p.cr);
    const cbFull = chromaUpsample(cbDown, width, height);
    const crFull = chromaUpsample(crDown, width, height);
    const cw = width / 2, ch = height / 2;
    const cbArr = new Array(pxCount / 4);
    const crArr = new Array(pxCount / 4);
    for (let cy = 0; cy < ch; cy++) {
      for (let cx = 0; cx < cw; cx++) {
        const srcIdx = cy * cw + cx;
        // 色度残差 = 降采样目标 - 前级升采样色度（在 4:2:0 网格上）
        // 前级色度在 2×2 块内是常数，取块左上角
        const fullIdx = (cy * 2) * width + (cx * 2);
        cbArr[srcIdx] = cbDown[srcIdx] - prevRecon[fullIdx].cb;
        crArr[srcIdx] = crDown[srcIdx] - prevRecon[fullIdx].cr;
      }
    }

    // 分别编码
    const yRes = encodeChanArr(yArr, width, height);
    const cbRes = encodeChanArr(cbArr, cw, ch);
    const crRes = encodeChanArr(crArr, cw, ch);

    lines.push(`G${lv} ${cg}`);
    lines.push("Y");
    lines.push(...yRes.lines);
    lines.push("CB");
    lines.push(...cbRes.lines);
    lines.push("CR");
    lines.push(...crRes.lines);

    // 更新 prevRecon（YUV 域）
    // Y：残差 + 前级 = 本级目标
    const newPrev = new Array(pxCount).fill(0).map(() => ({ y: 0, cb: 128, cr: 128 }));
    for (let i = 0; i < pxCount; i++) newPrev[i].y = yArr[i] + prevRecon[i].y;
    // 色度：升采样残差 + 前级
    const cbFullRes = chromaUpsample(cbArr, width, height);
    const crFullRes = chromaUpsample(crArr, width, height);
    for (let i = 0; i < pxCount; i++) {
      newPrev[i].cb = cbFullRes[i] + prevRecon[i].cb;
      newPrev[i].cr = crFullRes[i] + prevRecon[i].cr;
    }
    prevRecon = newPrev;
  }
  return lines.join("\n");
}

/** .tphoto-lossy2-prg 文本 → 像素数组（解码到指定级） */
export function lossy2PrgToPhoto(text: string, level: number): {
  pixels: Array<{ r: number; g: number; b: number }>;
  cumGran: number;
  meta: { width: number; height: number; count: number; levels: number };
} {
  const trimmed = text.trim();
  const lines = trimmed.split(/\r?\n/);
  const header = lines[0].trim().split(/\s+/);
  if (header[0] !== "TPHOTO-LOSSY2PRG") throw new Error("不是 .tphoto-lossy2-prg 文件");
  if (Number(header[1]) !== 1) throw new Error("版本不支持");

  const wLine = lines.find((l) => l.trim().startsWith("W "))!;
  const hLine = lines.find((l) => l.trim().startsWith("H "))!;
  const lLine = lines.find((l) => l.trim().startsWith("L "))!;
  const width = Number(wLine.trim().slice(2));
  const height = Number(hLine.trim().slice(2));
  const nLevels = Number(lLine.trim().slice(2));
  if (level < 0 || level >= nLevels) throw new Error(`级别越界: ${level} (0..${nLevels - 1})`);

  const pxCount = width * height;
  const cw = width / 2, ch = height / 2;
  const prevRecon: Array<{ y: number; cb: number; cr: number }> = new Array(pxCount).fill(0).map(() => ({ y: 0, cb: 128, cr: 128 }));
  let cumGran = 1;

  let i = 3; // 跳过头
  for (let lv = 0; lv <= level; lv++) {
    while (i < lines.length && !lines[i].trim().startsWith(`G${lv} `)) i++;
    if (i >= lines.length) throw new Error(`缺 G${lv} 行`);
    const cg = Number(lines[i].trim().slice(2));
    cumGran = cg;
    i++;
    // Y 块
    while (i < lines.length && lines[i].trim() !== "Y") i++;
    i++;
    const yR = decodeChanArr(lines, i, width, height);
    i = yR.nextIdx;
    // CB 块
    while (i < lines.length && lines[i].trim() !== "CB") i++;
    i++;
    const cbR = decodeChanArr(lines, i, cw, ch);
    i = cbR.nextIdx;
    // CR 块
    while (i < lines.length && lines[i].trim() !== "CR") i++;
    i++;
    const crR = decodeChanArr(lines, i, cw, ch);
    i = crR.nextIdx;

    // 更新 prevRecon
    const cbFull = chromaUpsample(cbR.arr, width, height);
    const crFull = chromaUpsample(crR.arr, width, height);
    for (let j = 0; j < pxCount; j++) {
      prevRecon[j].y = yR.arr[j] + prevRecon[j].y;
      prevRecon[j].cb = cbFull[j] + prevRecon[j].cb;
      prevRecon[j].cr = crFull[j] + prevRecon[j].cr;
    }
  }

  const pixels = yuvToRgb(prevRecon);
  return { pixels, cumGran, meta: { width, height, count: pxCount, levels: nLevels } };
}
