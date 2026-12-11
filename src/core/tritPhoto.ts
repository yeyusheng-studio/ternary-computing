/**
 * TritPhoto —— 原生三进制照片编解码
 *
 * 用户洞察："能不能用三进制存一张照片并恢复，原生三进制，不是翻译后的三进制"
 *
 * 原生 vs 翻译的分界：
 * - 翻译（没意义）：照片是 PNG 二进制文件 → 把二进制数据转三进制 → 换皮
 * - 原生（本模块）：照片的**像素值本身就是三进制数**——
 *   每像素 RGB 三通道量化成平衡三进制，存进三态内存，恢复时直接读出。
 *   全程三进制表示，不碰二进制文件格式。
 *
 * 编码方案：
 * - 每通道 0..255 → 减 128 → -128..127 → 平衡三进制，固定 6 trit
 *   （6 trit 平衡三进制范围 -364..364，足够）
 * - 每像素 = 18 trit（R+G+B）= 2 个字（9 trit/字）
 * - 地址 0 起连续分配，0=空 语义保留（未写的字是 EMPTY）
 */

import { TernaryMem } from "./ternaryMem.js";
import { toBalancedTernary, fromBalancedTernary } from "./ternary.js";

/** 每通道平衡三进制位数 */
export const CH_TRITS = 6;
/** 每字 trit 数（与内存一致） */
const WORD_TRITS = 9;

/** 照片存储起始地址：内存下界（索引 0）——从头部连续写，充分利用全部字 */
export function photoStart(mem: TernaryMem): string {
  return toBalancedTernary(-mem.addrHalf);
}

/** 0..255 通道值 → 固定 6 trit 平衡三进制串 */
export function channelToTrits(v: number): string {
  const x = v - 128; // -128..127
  const s = toBalancedTernary(x);
  return s.padStart(CH_TRITS, "0"); // 左补 0 到 6 trit
}

/** 6 trit 平衡三进制串 → 0..255 通道值 */
export function tritsToChannel(t: string): number {
  const x = fromBalancedTernary(t.trim());
  return x + 128;
}

export interface PhotoMeta {
  width: number;
  height: number;
  /** 每像素字地址（首字）数组 */
  pixelWords: string[];
}

/**
 * 照片 → 三态内存
 * @param pixels RGB 像素数组（长度 = width*height）
 * @param mem 目标三态内存
 * @param width 图像宽
 * @param height 图像高
 * @param startAddr 起始地址（平衡三进制串）
 */
export function photoToMem(
  pixels: Array<{ r: number; g: number; b: number }>,
  mem: TernaryMem,
  width: number,
  height: number,
  startAddr?: string,
): PhotoMeta {
  let addr = startAddr ?? photoStart(mem);
  const pixelWords: string[] = [];
  for (const px of pixels) {
    const t = channelToTrits(px.r) + channelToTrits(px.g) + channelToTrits(px.b); // 18 trit
    const w0 = t.slice(0, WORD_TRITS);
    const w1 = t.slice(WORD_TRITS, WORD_TRITS * 2);
    mem.writeRaw(addr, w0); // 定宽字，不用 normalize（会去前导 0）
    pixelWords.push(addr);
    const next = fromBalancedTernary(addr) + 1;
    addr = toBalancedTernary(next);
    mem.writeRaw(addr, w1);
    const next2 = fromBalancedTernary(addr) + 1;
    addr = toBalancedTernary(next2);
  }
  return { width, height, pixelWords };
}

/** 三态内存 → 照片像素（round-trip 恢复） */
export function memToPhoto(mem: TernaryMem, width: number, height: number, startAddr?: string): Array<{ r: number; g: number; b: number }> {
  const out: Array<{ r: number; g: number; b: number }> = [];
  let addr = startAddr ?? photoStart(mem);
  for (let i = 0; i < width * height; i++) {
    const w0 = mem.read(addr) ?? "000000000";
    const next = toBalancedTernary(fromBalancedTernary(addr) + 1);
    const w1 = mem.read(next) ?? "000000000";
    const t = w0 + w1; // 18 trit
    const r = tritsToChannel(t.slice(0, CH_TRITS));
    const g = tritsToChannel(t.slice(CH_TRITS, CH_TRITS * 2));
    const b = tritsToChannel(t.slice(CH_TRITS * 2, CH_TRITS * 3));
    out.push({ r, g, b });
    addr = toBalancedTernary(fromBalancedTernary(next) + 1);
  }
  return out;
}

/** 容量：某内存可存多少像素（每像素 2 字） */
export function capacity(mem: TernaryMem): number {
  return Math.floor(mem.memWords / 2);
}
