/**
 * TritPhotoAuto —— 场景级自适应：自动选 LZ77 路径 或 纯预测自适应+算术路径
 *
 * 待办（discussion-log 第 73/74 场）：场景级自适应决策层。
 *
 * 背景：LZ77 路径（.tphoto-lzh2d）在低熵合成/受控场景赢（平滑 0.461×、细节 0.786×），
 * 但纯预测自适应+算术路径（.tphoto-arith）在真实照片赢（0.996×，LZ77 是负资产）。
 * 第 74 场探针证实：平滑匹配率 97%→LZ77 赢、真实 7.9%→ARITH 赢、细节 10%→LZ77 微赢——
 * **无单一廉价判据能完美分界**，因此本模块接受"双跑取 min"为正确基线（压缩离线可接受）。
 *
 * 统一包装格式（.tphoto-auto，文本可读）：
 *   TPHOTO-AUTO 1
 *   W <宽>
 *   H <高>
 *   P <lzh2d | arith>
 *   <完整子格式体：.tphoto-lzh2d 或 .tphoto-arith 的内容（不含重复的 W/H，见下）>
 *
 * 注：子格式体直接内嵌完整文件内容（含各自头部），解码端剥离 .tphoto-auto 包装后
 * 按 P 字段调用对应解码函数。保持子格式零改动。
 */

import { photoToLzHuff2D, lzHuff2DToPhoto } from "./trit2DPredict.js";
import { photoToPhotoArith, photoArithToPhoto } from "./tritPhotoArith.js";

/** 压缩端用，统计各路径数据 trit 数（不含码表/方向流，仅纯 T/0/1 数据行） */
function dataTrits(file: string): number {
  let n = 0;
  for (const l of file.split("\n")) {
    const t = l.trim();
    if (/^[Tt01]+$/.test(t)) n += t.length;
  }
  return n;
}

/** 像素数组 → .tphoto-auto 文本（自动选 lzh2d 或 arith 中 bpp 更低的） */
export function photoToPhotoAuto(
  pixels: Array<{ r: number; g: number; b: number }>,
  width: number,
  height: number,
): string {
  if (pixels.length !== width * height) throw new Error("像素数量不匹配");
  const lzFile = photoToLzHuff2D(pixels, width, height);
  const arFile = photoToPhotoArith(pixels, width, height);
  // 比较数据 trit（纯 T/0/1 行），取小者
  const lzT = dataTrits(lzFile);
  const arT = dataTrits(arFile);
  const path = lzT <= arT ? "lzh2d" : "arith";
  const body = path === "lzh2d" ? lzFile : arFile;
  return `TPHOTO-AUTO 1\nW ${width}\nH ${height}\nP ${path}\n${body}`;
}

/** .tphoto-auto 文本 → 像素数组（按 P 字段路由解码） */
export function photoAutoToPhoto(text: string): {
  pixels: Array<{ r: number; g: number; b: number }>;
  meta: { width: number; height: number; count: number };
} {
  const trimmed = text.trim();
  const lines = trimmed.split(/\r?\n/);
  const header = lines[0].trim().split(/\s+/);
  if (header[0] !== "TPHOTO-AUTO") throw new Error("不是 .tphoto-auto 文件");
  if (Number(header[1]) !== 1) throw new Error("版本不支持");
  const pLine = lines.find((l) => l.trim().startsWith("P "))!;
  const path = pLine.trim().slice(2).trim();
  // auto 头部 4 行（TPHOTO-AUTO/W/H/P），body 从第 4 行（index 4）开始
  const body = lines.slice(4).join("\n");
  if (path === "lzh2d") return lzHuff2DToPhoto(body);
  if (path === "arith") return photoArithToPhoto(body);
  throw new Error(`未知路径: ${path}`);
}
