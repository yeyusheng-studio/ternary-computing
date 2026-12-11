/**
 * TritLossyYuv —— 三进制有损压缩 + YCbCr 变换 + 色度抽样（.tphoto-lossy2）
 *
 * 待办（discussion-log 第 61 场）：YCbCr 固化进有损格式。
 * verify81 已实验验证：YCbCr+色度抽样把 36dB 从 2.02× 降到 1.10×（接近打平 WebP），
 * 颜色空间是高质量区主差距。本模块把它固化成真实格式。
 *
 * 设计：
 * - **色彩空间**：RGB → YCbCr（ITU-R BT.601 full range），Cb/Cr 4:2:0 降采样
 *   （每 2×2 块平均，升采样用复制），Y 全分辨率
 * - **量化**：每通道独立对称量化（Y 粒度细、Cb/Cr 粒度粗，人眼对色度不敏感）
 * - **预测**：逐行最优预测（复用 tritLossy 的 bestPerRowResidual），三通道共用方向
 * - **熵编码**：三通道残差三进制算术编码（复用 tritArith）
 *
 * 文件格式（.tphoto-lossy2，文本可读）：
 *   TPHOTO-LOSSY2 1
 *   W <宽> / H <高> / YC <y粒度> <cb粒度> <cr粒度>
 *   D <方向流>           ← Y 每行一个（H trit）；Cb/Cr 每 2 行共用行方向
 *   Y <C <n>/<N <sym>/频率表/编码流>  ← Y 通道（N 符号）
 *   CB ... / CR ...      ← 色度通道（N/4 符号）
 */

import { buildModel, arithEncode, arithDecode } from "./tritArith.js";
import { bestPerRowResidual, residualToPixels } from "./tritLossy.js";

const PER_LINE = 81;

/** RGB → YCbCr（BT.601 full range, 0..255） */
export function rgbToYuv(pxArr: Array<{ r: number; g: number; b: number }>): Array<{ y: number; cb: number; cr: number }> {
  return pxArr.map((p) => ({
    y: Math.round(0.299 * p.r + 0.587 * p.g + 0.114 * p.b),
    cb: Math.round(128 - 0.168736 * p.r - 0.331264 * p.g + 0.5 * p.b),
    cr: Math.round(128 + 0.5 * p.r - 0.418688 * p.g - 0.081312 * p.b),
  }));
}

/** YCbCr → RGB（BT.601 full range） */
export function yuvToRgb(yuvArr: Array<{ y: number; cb: number; cr: number }>): Array<{ r: number; g: number; b: number }> {
  return yuvArr.map((p) => {
    const y = p.y, cb = p.cb - 128, cr = p.cr - 128;
    const r = Math.max(0, Math.min(255, Math.round(y + 1.402 * cr)));
    const g = Math.max(0, Math.min(255, Math.round(y - 0.344136 * cb - 0.714136 * cr)));
    const b = Math.max(0, Math.min(255, Math.round(y + 1.772 * cb)));
    return { r, g, b };
  });
}

/** 4:2:0 色度降采样（每 2×2 块平均） */
export function chromaDownsample(yuvArr: Array<{ y: number; cb: number; cr: number }>, W: number, H: number, key: "cb" | "cr"): number[] {
  const out: number[] = [];
  for (let y = 0; y < H; y += 2) {
    for (let x = 0; x < W; x += 2) {
      const v = (
        yuvArr[y * W + x][key] + yuvArr[y * W + x + 1][key] +
        yuvArr[(y + 1) * W + x][key] + yuvArr[(y + 1) * W + x + 1][key]
      ) / 4;
      out.push(Math.round(v));
    }
  }
  return out;
}

/** 4:2:0 色度升采样（每 2×2 块复制） */
export function chromaUpsample(chroma: number[], W: number, H: number): number[] {
  const out: number[] = [];
  const cw = W / 2;
  for (let cy = 0; cy < H / 2; cy++) {
    const base = cy * cw;
    for (let y = 0; y < 2; y++) {
      for (let cx = 0; cx < W / 2; cx++) {
        const v = chroma[base + cx];
        out.push(v); out.push(v);
      }
    }
  }
  return out;
}

/** 单通道：量化 → 逐行最优预测 → 算术编码，返回文本行 + 预测像素 */
function encodeChanArr(arr: number[], G: number, W: number, H: number, label: string): { lines: string[]; recon: Array<{ r: number; g: number; b: number }> } {
  const q = arr.map((v) => Math.round(v / G) * G);
  // 包装成单通道像素（用 r 通道承载）
  const single = q.map((v) => ({ r: v, g: 0, b: 0 }));
  const { chans, dirs } = bestPerRowResidual(single, W, H);
  const dirStr = dirs.map((d) => (d === 0 ? "T" : d === 1 ? "0" : "1")).join("");
  const freqs = new Map<number, number>();
  for (const v of chans[0]) freqs.set(v, (freqs.get(v) ?? 0) + 1);
  const model = buildModel(freqs);
  const code = arithEncode(chans[0] as any, model);
  const lines: string[] = [];
  lines.push(label);
  lines.push("D " + dirStr);
  lines.push(`C ${q.length}`);
  lines.push(`N ${model.syms.length}`);
  for (const s of model.syms) lines.push(`${s} ${freqs.get(s)}`);
  for (let i = 0; i < code.length; i += PER_LINE) lines.push(code.slice(i, i + PER_LINE));
  // 还原像素（逆预测 + 量化）
  const recon = residualToPixels([chans[0], [], []], dirs, W, H);
  return { lines, recon };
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
  while (i < lines.length && !/^(Y|CB|CR)\s*$/.test(lines[i].trim()) && !lines[i].trim().startsWith("D ")) {
    const t = lines[i].trim();
    if (/^[Tt01]+$/.test(t)) code += t;
    i++;
  }
  const model = buildModel(freqs);
  const res = arithDecode(code, model, count) as unknown as number[];
  // 逆预测还原
  const dirs = [];
  for (let y = 0; y < H; y++) dirs.push(dirStr[y] === "T" ? 0 : dirStr[y] === "0" ? 1 : 2);
  const recon = residualToPixels([res as unknown as number[], [], []], dirs, W, H);
  const arr = recon.map((p) => p.r);
  return { arr, nextIdx: i };
}

/**
 * 像素数组 → .tphoto-lossy2 文本（YCbCr + 色度抽样）
 * @param gy Y 通道量化粒度（细）
 * @param gc Cb/Cr 通道量化粒度（粗，人眼对色度不敏感）
 */
export function photoToLossyYuv(
  pixels: Array<{ r: number; g: number; b: number }>,
  width: number,
  height: number,
  gy: number,
  gc: number,
): string {
  if (pixels.length !== width * height) throw new Error("像素数量不匹配");
  if (!Number.isInteger(gy) || gy <= 0 || !Number.isInteger(gc) || gc <= 0) throw new Error("非法粒度");
  if (width % 2 !== 0 || height % 2 !== 0) throw new Error("YCbCr 4:2:0 需要偶数尺寸");

  const yuv = rgbToYuv(pixels);
  const yArr = yuv.map((p) => p.y);
  const cbArr = chromaDownsample(yuv, width, height, "cb");
  const crArr = chromaDownsample(yuv, width, height, "cr");
  const cw = width / 2, ch = height / 2;

  const yRes = encodeChanArr(yArr, gy, width, height, "Y");
  const cbRes = encodeChanArr(cbArr, gc, cw, ch, "CB");
  const crRes = encodeChanArr(crArr, gc, cw, ch, "CR");

  const lines: string[] = [];
  lines.push("TPHOTO-LOSSY2 1");
  lines.push(`W ${width}`);
  lines.push(`H ${height}`);
  lines.push(`YC ${gy} ${gc}`);
  lines.push(...yRes.lines);
  lines.push(...cbRes.lines);
  lines.push(...crRes.lines);
  return lines.join("\n");
}

/** .tphoto-lossy2 文本 → 像素数组（量化像素） */
export function lossyYuvToPhoto(text: string): {
  pixels: Array<{ r: number; g: number; b: number }>;
  meta: { width: number; height: number; count: number; gy: number; gc: number };
} {
  const trimmed = text.trim();
  const lines = trimmed.split(/\r?\n/);
  const header = lines[0].trim().split(/\s+/);
  if (header[0] !== "TPHOTO-LOSSY2") throw new Error("不是 .tphoto-lossy2 文件");
  if (Number(header[1]) !== 1) throw new Error("版本不支持");

  const wLine = lines.find((l) => l.trim().startsWith("W "))!;
  const hLine = lines.find((l) => l.trim().startsWith("H "))!;
  const ycLine = lines.find((l) => l.trim().startsWith("YC "))!;
  const width = Number(wLine.trim().slice(2));
  const height = Number(hLine.trim().slice(2));
  const ycParts = ycLine.trim().slice(3).split(/\s+/);
  const gy = Number(ycParts[0]);
  const gc = Number(ycParts[1]);

  const yIdx = lines.findIndex((l) => l.trim() === "Y");
  if (yIdx < 0) throw new Error("缺 Y 块");
  const yR = decodeChanArr(lines, yIdx + 1, width, height);
  const cbIdx = lines.findIndex((l) => l.trim() === "CB");
  if (cbIdx < 0) throw new Error("缺 CB 块");
  const cw = width / 2, ch = height / 2;
  const cbR = decodeChanArr(lines, cbIdx + 1, cw, ch);
  const crIdx = lines.findIndex((l) => l.trim() === "CR");
  if (crIdx < 0) throw new Error("缺 CR 块");
  const crR = decodeChanArr(lines, crIdx + 1, cw, ch);

  // 还原 YUV → RGB
  const cbUp = chromaUpsample(cbR.arr, width, height);
  const crUp = chromaUpsample(crR.arr, width, height);
  const yuvRecon = [];
  for (let i = 0; i < width * height; i++) yuvRecon.push({ y: yR.arr[i], cb: cbUp[i], cr: crUp[i] });
  const pixels = yuvToRgb(yuvRecon);
  return { pixels, meta: { width, height, count: width * height, gy, gc } };
}
