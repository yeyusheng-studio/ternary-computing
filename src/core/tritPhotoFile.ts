/**
 * TritPhotoFile —— 原生三进制图片文件格式（.tphoto）
 *
 * 目标：让照片以"纯三进制"的形式落盘为文件，不依赖 PNG/JPEG 等二进制格式。
 * 延续"原生三进制"原则：像素值本身就是三进制数，文件内容也是 trit 流。
 *
 * 设计：
 * - 每通道 6 trit 平衡三进制（同 tritPhoto），每像素 18 trit（R+G+B）
 * - 文件 = 头 + trit 流
 * - 纯文本可读（T/0/1），可验证，round-trip 无损
 *
 * 与内存版本的区别：
 * - tritPhoto.ts 把照片存进三态内存（受内存容量限制）
 * - 本模块把照片存成独立文件（不受内存限制，任意分辨率）
 */

import { toBalancedTernary, fromBalancedTernary } from "./ternary.js";

/** 每通道平衡三进制位数 */
export const CH_TRITS = 6;
/** 每像素 trit 数（R+G+B） */
export const PX_TRITS = CH_TRITS * 3;
/** 魔数 + 版本 */
export const TPHOTO_MAGIC = "TPHOTO";
export const TPHOTO_VERSION = 1;

/** 0..255 通道值 → 固定 6 trit 平衡三进制串（含 T） */
export function channelToTrits(v: number): string {
  const x = v - 128; // -128..127
  const s = toBalancedTernary(x);
  return s.padStart(CH_TRITS, "0");
}

/** 6 trit 平衡三进制串 → 0..255 通道值 */
export function tritsToChannel(t: string): number {
  const x = fromBalancedTernary(t.trim());
  return x + 128;
}

export interface TphotoMeta {
  width: number;
  height: number;
  /** 像素总数 */
  count: number;
}

/**
 * 像素数组 → .tphoto 文本
 * 格式：
 *   TPHOTO 1
 *   W <宽>
 *   H <高>
 *   <trit 流，每像素 18 trit，每 9 像素换行便于阅读>
 */
export function photoToFile(
  pixels: Array<{ r: number; g: number; b: number }>,
  width: number,
  height: number,
): string {
  if (pixels.length !== width * height) {
    throw new Error(`像素数量不匹配: ${pixels.length} ≠ ${width}×${height}`);
  }
  const lines: string[] = [];
  lines.push(`${TPHOTO_MAGIC} ${TPHOTO_VERSION}`);
  lines.push(`W ${width}`);
  lines.push(`H ${height}`);
  // 数据区：每像素 18 trit
  let buf = "";
  const chunks: string[] = [];
  for (const px of pixels) {
    buf += channelToTrits(px.r) + channelToTrits(px.g) + channelToTrits(px.b);
    if (buf.length >= 9 * 18) { // 9 像素 = 162 trit 一行
      chunks.push(buf);
      buf = "";
    }
  }
  if (buf) chunks.push(buf);
  lines.push(...chunks);
  return lines.join("\n");
}

/**
 * .tphoto 文本 → 像素数组
 */
export function fileToPhoto(text: string): { pixels: Array<{ r: number; g: number; b: number }>; meta: TphotoMeta } {
  const trimmed = text.trim();
  if (!trimmed) throw new Error("空文件");
  const lines = trimmed.split(/\r?\n/);
  // 头：TPHOTO <版本>
  const header = lines[0].trim().split(/\s+/);
  if (header[0] !== TPHOTO_MAGIC) throw new Error(`不是 .tphoto 文件（缺少 ${TPHOTO_MAGIC} 魔数）`);
  const version = Number(header[1]);
  if (version !== TPHOTO_VERSION) throw new Error(`不支持的版本: ${version}（当前 ${TPHOTO_VERSION}）`);

  // W / H
  const wLine = lines.find((l) => l.trim().startsWith("W "));
  const hLine = lines.find((l) => l.trim().startsWith("H "));
  if (!wLine || !hLine) throw new Error("缺少 W/H 头");
  const width = Number(wLine.trim().slice(2).trim());
  const height = Number(hLine.trim().slice(2).trim());
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    throw new Error(`非法尺寸: ${width}×${height}`);
  }

  // 数据区：跳过头部行，收集 trit 字符
  const dataStart = lines.findIndex((l, i) => i > 0 && !/^[WH]\s+\d+$/.test(l.trim()));
  const dataLines = dataStart >= 0 ? lines.slice(dataStart) : [];
  const tritStream = dataLines.join("").replace(/[^Tt01]/g, "");
  const need = width * height * PX_TRITS;
  if (tritStream.length < need) {
    throw new Error(`trit 数据不足: 需要 ${need}，实际 ${tritStream.length}`);
  }

  const pixels: Array<{ r: number; g: number; b: number }> = [];
  for (let i = 0; i < need; i += PX_TRITS) {
    const t = tritStream.slice(i, i + PX_TRITS);
    const r = tritsToChannel(t.slice(0, CH_TRITS));
    const g = tritsToChannel(t.slice(CH_TRITS, CH_TRITS * 2));
    const b = tritsToChannel(t.slice(CH_TRITS * 2, CH_TRITS * 3));
    pixels.push({ r, g, b });
  }
  return { pixels, meta: { width, height, count: width * height } };
}

/** UTF-8 字节数（浏览器兼容，不依赖 Buffer） */
function utf8Bytes(s: string): number {
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.codePointAt(i)!;
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c < 0x10000) n += 3;
    else { n += 4; i++; }
  }
  return n;
}

/** 校验 .tphoto 文本结构（返回诊断信息，供面板显示） */
export function inspectTphoto(text: string): { width: number; height: number; trits: number; bytes: number } {
  const trimmed = text.trim();
  const lines = trimmed.split(/\r?\n/);
  const header = lines[0]?.trim().split(/\s+/);
  if (header?.[0] !== TPHOTO_MAGIC) throw new Error("不是 .tphoto 文件");
  const wLine = lines.find((l) => l.trim().startsWith("W "));
  const hLine = lines.find((l) => l.trim().startsWith("H "));
  const width = Number(wLine?.trim().slice(2));
  const height = Number(hLine?.trim().slice(2));
  const dataStart = lines.findIndex((l, i) => i > 0 && !/^[WH]\s+\d+$/.test(l.trim()));
  const trits = (dataStart >= 0 ? lines.slice(dataStart) : []).join("").replace(/[^Tt01]/g, "").length;
  return { width, height, trits, bytes: utf8Bytes(trimmed) };
}
