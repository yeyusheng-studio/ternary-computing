/**
 * TritRGB —— 三元色（RGB27）格式：每像素 9 trit = 3 通道 × 3 trit（平衡 -13..13 = 27 级）
 *
 * 为什么"适合三进制"：
 *  - 1 像素 = 1 个 9-trit 字，与统一三态池的单元 **1:1 对应**——零浪费，是帧缓冲的原生格式
 *    （对比二进制 RGB888 = 24 bit，与存储单元无此 1:1）
 *  - 平衡记法：通道值 T..111（-13..13）对称分布，0 = 中灰（亮度的对称中心）
 *  - 27³ = 19,683 色；同一个 9-trit 字：当 9 个 1-trit 像素=高清三态，当 1 个 RGB27 像素=低清高色深
 *    ——空间分辨率与色深在固定容量上的权衡（verify162 实证）
 *
 * 文件格式（简单版）：
 *   魔数 "1T0T"（4 trit 签名）+ 宽（9 trit 平衡）+ 高（9 trit 平衡）+ 像素流（每像素 9 trit 连写）
 *   压缩管线可复用 .tphoto 的 RLE/Huffman（verify62/64），本模块只管像素编码与容器。
 */
import { toBalancedTernary, fromBalancedTernary } from "./ternary.js";

export const RGB27_LEVELS = 27;              // 3^3，每通道级数
export const RGB27_COLORS = 27 ** 3;         // 19,683
export const MAGIC = "1T0T";                 // 文件签名（4 trit）

/** 通道 0..255 → 平衡级 -13..13（27 级） */
export function rgbLevel(v: number): number {
  return Math.round(Math.max(0, Math.min(255, v)) / 255 * 26) - 13;
}
/** 平衡级 -13..13 → 通道 0..255 */
export function rgbUnlevel(t: number): number {
  return Math.round((t + 13) * 255 / 26);
}

/** 像素 (r,g,b 0..255) → 9-trit 串（RRR GGG BBB，平衡记法） */
export function pixelToTrits(r: number, g: number, b: number): string {
  return [rgbLevel(r), rgbLevel(g), rgbLevel(b)]
    .map((v) => toBalancedTernary(v).padStart(3, "0"))
    .join("");
}

/** 9-trit 串 → 像素 {r,g,b}（0..255） */
export function tritsToPixel(trits9: string): { r: number; g: number; b: number } {
  const t = (trits9 || "").padStart(9, "0");
  return {
    r: rgbUnlevel(fromBalancedTernary(t.slice(0, 3))),
    g: rgbUnlevel(fromBalancedTernary(t.slice(3, 6))),
    b: rgbUnlevel(fromBalancedTernary(t.slice(6, 9))),
  };
}

/** 像素流 → 9-trit 串（可逐像素写池：第 i 像素 = 字 fbBase+i） */
export function imageToTritStream(w: number, h: number, rgba: Uint8ClampedArray): string {
  let out = "";
  for (let p = 0; p < w * h; p++) {
    out += pixelToTrits(rgba[p * 4], rgba[p * 4 + 1], rgba[p * 4 + 2]);
  }
  return out;
}

/** 9-trit 像素流 → RGBA 图像 */
export function tritStreamToImage(w: number, h: number, trits: string): Uint8ClampedArray {
  const px = new Uint8ClampedArray(w * h * 4);
  for (let p = 0; p < w * h; p++) {
    const t = tritsToPixel(trits.slice(p * 9, p * 9 + 9));
    px[p * 4] = t.r; px[p * 4 + 1] = t.g; px[p * 4 + 2] = t.b; px[p * 4 + 3] = 255;
  }
  return px;
}

/** 图像 → TritRGB 文件串（魔数 + 宽 + 高 + 像素流） */
export function encodeImage(w: number, h: number, rgba: Uint8ClampedArray): string {
  return MAGIC + toBalancedTernary(w).padStart(9, "0") + toBalancedTernary(h).padStart(9, "0") + imageToTritStream(w, h, rgba);
}

/** TritRGB 文件串 → 图像 */
export function decodeImage(s: string): { w: number; h: number; rgba: Uint8ClampedArray } | null {
  if (!s.startsWith(MAGIC) || s.length < 4 + 9 + 9) return null;
  const w = fromBalancedTernary(s.slice(4, 13));
  const h = fromBalancedTernary(s.slice(13, 22));
  const px = s.slice(22);
  if (px.length < w * h * 9) return null;
  return { w, h, rgba: tritStreamToImage(w, h, px.slice(0, w * h * 9)) };
}
