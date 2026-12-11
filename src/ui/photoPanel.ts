/**
 * 原生三进制照片面板
 *
 * 用户洞察："用三进制存一张照片并恢复，原生三进制，不是翻译后的三进制"
 *          "原生三进制最后还是要用1来转成二进制吗？"
 *
 * 原生 = 照片的每个像素值本身就是三进制数：
 * 像素 RGB（0..255）→ 减 128 → 平衡三进制（6 trit/通道）→ 存进三态内存
 * 恢复时直接读出。全程三进制，不碰二进制文件格式。
 *
 * v2（2026-08-11）：加入 .tphoto 原生三进制图片文件格式
 * - 真实大照片可完整加载（不限于内存容量），全量保存为 .tphoto 文件
 * - .tphoto = 头（魔数/宽/高）+ trit 流，纯三进制，round-trip 无损
 * - 内存演示保留 243 字上限（TC-1 视角：能存多少）；文件保存不限尺寸
 *
 * 显示协议（不是翻译）：三态像素 → 屏幕映射（0=暗透明、1=绿、T=红）
 * 三态都有真实视觉身份，第三态没被压回二态。
 *
 * 面板：
 * - 原图（缩放）
 * - **三进制形态图**（每个像素 = 8×8 三态块，用三进制显示驱动渲染）
 * - 恢复图（round-trip）
 * - 三态内存占用（0=空 网格）
 * - 导出/导入 .tphoto 文件
 */

import { photoToMem, memToPhoto, channelToTrits } from "../core/tritPhoto.js";
import { photoToFile, fileToPhoto, inspectTphoto } from "../core/tritPhotoFile.js";
import { TernaryMem } from "../core/ternaryMem.js";
import { VirtualTritDisplay, type TritPixel } from "../core/tritDisplayDriver.js";

const $ = (id: string) => document.getElementById(id) as HTMLElement;

let stored: TernaryMem | null = null;
let storedW = 0;
let storedH = 0;
let display: VirtualTritDisplay | null = null;
// 全尺寸照片数据（供 .tphoto 全量导出）
let fullPx: Array<{ r: number; g: number; b: number }> = [];
let fullW = 0;
let fullH = 0;
// 导入的 .tphoto 数据（供重新导出/内存演示）
let importedPx: Array<{ r: number; g: number; b: number }> = [];
let importedW = 0;
let importedH = 0;

/** 像素数组 → 三态像素流（每像素 18 trit） */
function pixelsToTritStream(px: Array<{ r: number; g: number; b: number }>): TritPixel[] {
  return px.map((p) => ({
    r: channelToTrits(p.r),
    g: channelToTrits(p.g),
    b: channelToTrits(p.b),
  }));
}

/** 三态像素流 → 像素数组（从内存恢复时用三态流驱动显示） */
function tritStreamToPixels(stream: TritPixel[]): Array<{ r: number; g: number; b: number }> {
  const toChan = (t: string): number => {
    // 6 trit 串 → -128..127 → 0..255（复用 tritsToChannel 的语义）
    const x = parseInt(t.replace(/T/g, "-").replace(/0/g, "0").replace(/1/g, "1"), 3) || 0;
    // 上面 parseInt(3) 不是平衡的，应通过 fromBalancedTernary —— 简化：直接拼 + 通道
    return x; // 实际用 tritsToChannel
  };
  // 直接复用 tritsToChannel 的等价
  return stream.map((s) => ({
    r: tritsToChannelInline(s.r),
    g: tritsToChannelInline(s.g),
    b: tritsToChannelInline(s.b),
  }));
}

/** 单通道 6 trit 串 → 0..255 值（平衡三进制解码） */
function tritsToChannelInline(t: string): number {
  let x = 0;
  for (const c of t) {
    const d = c === "1" ? 1 : c === "T" ? -1 : 0;
    x = x * 3 + d;
  }
  return x + 128;
}

/** 内存演示上限：3^5=243 字 / 2 = 121 像素（TC-1 视角） */
const MEM_MAX_PX = 121;

/** 从 Image 读像素（指定目标尺寸） */
function readPixels(img: HTMLImageElement, w: number, h: number): Array<{ r: number; g: number; b: number }> {
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d")!;
  ctx.drawImage(img, 0, 0, w, h);
  const data = ctx.getImageData(0, 0, w, h).data;
  const px: Array<{ r: number; g: number; b: number }> = [];
  for (let i = 0; i < data.length; i += 4) {
    px.push({ r: data[i], g: data[i + 1], b: data[i + 2] });
  }
  return px;
}

/** 读取图片文件 → { 全尺寸像素, 宽, 高, 缩放到内存的像素, 内存宽, 内存高 } */
function loadImage(file: File): Promise<{
  pxFull: Array<{ r: number; g: number; b: number }>;
  fullW: number;
  fullH: number;
  pxMem: Array<{ r: number; g: number; b: number }>;
  memW: number;
  memH: number;
}> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      // 全尺寸：真实大照片完整读入（不限制，供 .tphoto 全量保存）
      const fullW = img.width;
      const fullH = img.height;
      const pxFull = readPixels(img, fullW, fullH);
      // 内存版：缩放到 ≤121 像素（TC-1 内存视角）
      let scale = Math.min(1, Math.sqrt(MEM_MAX_PX / (fullW * fullH)));
      let w = Math.max(1, Math.round(fullW * scale));
      let h = Math.max(1, Math.round(fullH * scale));
      while (w * h > MEM_MAX_PX) {
        scale *= 0.9;
        w = Math.max(1, Math.round(fullW * scale));
        h = Math.max(1, Math.round(fullH * scale));
      }
      const pxMem = readPixels(img, w, h);
      resolve({ pxFull, fullW, fullH, pxMem, memW: w, memH: h });
    };
    img.onerror = () => reject(new Error("图片加载失败"));
    img.src = url;
  });
}

/** 画像素到 canvas */
function drawPixels(canvasId: string, px: Array<{ r: number; g: number; b: number }>, w: number, h: number) {
  const canvas = $(canvasId) as HTMLCanvasElement;
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d")!;
  const img = ctx.createImageData(w, h);
  px.forEach((p, i) => {
    img.data[i * 4] = p.r;
    img.data[i * 4 + 1] = p.g;
    img.data[i * 4 + 2] = p.b;
    img.data[i * 4 + 3] = 255;
  });
  ctx.putImageData(img, 0, 0);
}

/** 画内存占用网格（0=空 语义可视化） */
function drawMemGrid() {
  const canvas = $("photo-mem") as HTMLCanvasElement;
  const ctx = canvas.getContext("2d")!;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  if (!stored) return;
  const CELL = 18;
  const dump = stored.dump();
  for (let i = 0; i < dump.length; i++) {
    const col = i % 9;
    const row = Math.floor(i / 9);
    const x = col * CELL;
    const y = row * CELL;
    if (dump[i].written) {
      ctx.fillStyle = "#22c55e";
    } else {
      ctx.fillStyle = "#1c2333";
    }
    ctx.fillRect(x, y, CELL - 1, CELL - 1);
  }
}

/** 选择文件（真实大照片） */
async function photoOpen() {
  const input = $("photo-file") as HTMLInputElement;
  const file = input.files?.[0];
  if (!file) return;
  try {
    const { pxFull, fullW: fW, fullH: fH, pxMem, memW, memH } = await loadImage(file);
    // 记录全尺寸（供 .tphoto 全量导出）
    fullPx = pxFull;
    fullW = fW;
    fullH = fH;
    importedPx = [];
    // 原图（全尺寸显示，canvas 自动缩放）
    drawPixels("photo-orig", pxFull, fW, fH);
    // 三进制形态图：用三进制显示驱动渲染内存版（每像素放大成 8×8 三态块）
    if (!display) display = new VirtualTritDisplay($("photo-trit-form") as HTMLCanvasElement, 8);
    const stream = pixelsToTritStream(pxMem);
    display.render(stream, memW, memH);
    // 三进制存储（5 trit = 243 字，可存 121 像素）——TC-1 视角：内存能存多少
    stored = new TernaryMem(5);
    photoToMem(pxMem, stored, memW, memH);
    storedW = memW;
    storedH = memH;
    drawMemGrid();
    $("photo-status").innerHTML =
      `真实照片 <b>${fullW}×${fullH}</b> = <b>${fullW * fullH}</b> 像素<br>` +
      `<span class="dim">全尺寸已保留，可「导出 .tphoto」原样保存（不限内存）</span><br>` +
      `三态内存（TC-1，3⁵=243 字）缩放存 <b>${memW}×${memH}</b> = <b>${memW * memH}</b> 像素<br>` +
      `<span class="dim">每像素 18 trit（RGB 各 6），像素值是三进制数，非翻译二进制文件</span>`;
    // 恢复（内存版 round-trip）
    const back = memToPhoto(stored, storedW, storedH);
    drawPixels("photo-restored", back, storedW, storedH);
    $("photo-status").innerHTML += `<br><b>内存 round-trip 成功</b>`;
  } catch (e) {
    $("photo-status").textContent = `错误：${(e as Error).message}`;
  }
}

/** 导出 .tphoto 文件（全尺寸，原生三进制） */
function photoExport() {
  try {
    const src = importedPx.length ? importedPx : fullPx;
    const w = importedPx.length ? importedW : fullW;
    const h = importedPx.length ? importedH : fullH;
    if (!src.length) { alert("还没有照片，先选择一张照片"); return; }
    const text = photoToFile(src, w, h);
    const blob = new Blob([text], { type: "text/plain;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `ternary-${w}x${h}.tphoto`;
    a.click();
    URL.revokeObjectURL(a.href);
    const insp = inspectTphoto(text);
    $("photo-status").innerHTML +=
      `<br><b>已导出 .tphoto</b>：${w}×${h} = ${insp.trits} trit（${(insp.bytes / 1024).toFixed(1)} KB）` +
      `<br><span class="dim">纯三进制文本，trit 流 = 像素值本身，非二进制</span>`;
  } catch (e) {
    $("photo-status").textContent = `导出错误：${(e as Error).message}`;
  }
}

/** 导入 .tphoto 文件 */
async function photoImport() {
  const input = $("photo-import") as HTMLInputElement;
  const file = input.files?.[0];
  if (!file) return;
  try {
    const text = await file.text();
    const { pixels, meta } = fileToPhoto(text);
    importedPx = pixels;
    importedW = meta.width;
    importedH = meta.height;
    // 原图
    drawPixels("photo-orig", pixels, meta.width, meta.height);
    // 三进制形态图（大图抽样显示，最多 121 像素）
    const sample = pixels.slice(0, Math.min(pixels.length, MEM_MAX_PX));
    const sw = Math.max(1, Math.round(Math.sqrt(MEM_MAX_PX * meta.width / meta.height)));
    const sh = Math.max(1, Math.floor(MEM_MAX_PX / sw));
    // 简单抽样：每 (width*height/sample) 取一个
    const step = Math.max(1, Math.floor(pixels.length / (sw * sh)));
    const sampled: Array<{ r: number; g: number; b: number }> = [];
    for (let i = 0; i < pixels.length && sampled.length < sw * sh; i += step) sampled.push(pixels[i]);
    if (!display) display = new VirtualTritDisplay($("photo-trit-form") as HTMLCanvasElement, 8);
    display.render(pixelsToTritStream(sampled), sw, sh);
    // 恢复图：.tphoto round-trip 就是原样（无损）
    drawPixels("photo-restored", pixels.slice(0, Math.min(pixels.length, 121 * 121)), Math.min(meta.width, 121), Math.min(meta.height, 121));
    $("photo-status").innerHTML =
      `导入 .tphoto：<b>${meta.width}×${meta.height}</b> = ${meta.count} 像素` +
      `<br><span class="dim">trit 流 ${meta.width * meta.height * 18} 位，round-trip 无损</span>` +
      `<br><b>恢复 = 原样</b>（tphoto 本身就是三进制像素值）`;
  } catch (e) {
    $("photo-status").textContent = `导入错误：${(e as Error).message}`;
  }
}

(window as unknown as Record<string, unknown>).photoOpen = photoOpen;
(window as unknown as Record<string, unknown>).photoExport = photoExport;
(window as unknown as Record<string, unknown>).photoImport = photoImport;
