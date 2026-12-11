/**
 * RasterPanel —— TC-2 真栅格显示面板（ISA FAR 加宽寻址演示）
 *
 * buildRaster() 整机：池 3¹²=531441 字，机器码测试卡程序（29,163 条指令，含
 * 14,580 条 FAR 基址+偏移写）把 486×270 三态测试卡写进远栅格显存（265000）。
 * 本面板把栅格 FB 按**真实像素**渲染到内部 1920×1080 canvas——每个 trit = 1 像素，
 * 1=绿 / T=红 / 0=暗，×4 上采样填满 1080P。
 */

import { buildRaster, Tc2Raster, Tc2RasterAnim, buildRasterAnim, buildRaster1080, Tc2Raster1080, buildRaster1080rgb, Tc2Raster1080RGB, RASTER_W, RASTER_H } from "../core/tc2System.js";
import { toBalancedTernary, fromBalancedTernary } from "../core/ternary.js";
import { rgbLevel, rgbUnlevel, pixelToTrits, tritsToPixel } from "../core/tritRGB.js";

const $ = (id: string) => document.getElementById(id) as HTMLElement;

let ras: Tc2Raster | Tc2RasterAnim | null = null;
let animTimer: number | null = null;
const MON_W = 1920, MON_H = 1080;
const RASTER_COLS = RASTER_W / 9;   // 54

/** 三态色：1=绿 3fb950 / T=红 f85149 / 0=暗 0d1117 */
const TRIT_COLOR: Record<string, [number, number, number]> = {
  "1": [63, 185, 80],
  "T": [248, 81, 73],
  "0": [13, 17, 23],
};

function tritCounts(): { one: number; T: number; zero: number } {
  const c = { one: 0, T: 0, zero: 0 };
  if (!ras) return c;
  for (let row = 0; row < RASTER_H; row++) {
    for (let col = 0; col < RASTER_COLS; col++) {
      for (const ch of ras.readWord(row, col).padStart(9, "0")) {
        if (ch === "1") c.one++; else if (ch === "T") c.T++; else c.zero++;
      }
    }
  }
  return c;
}

/** 持久小画布（486×270）：每帧只填 13 万像素，GPU 最近邻上采样到 1920×1080——30fps 关键优化 */
let rasterCanvas: HTMLCanvasElement | null = null;
let rasterCtx: CanvasRenderingContext2D | null = null;
let rasterImg: ImageData | null = null;
/** 彩色模式（RGB27）：1 格 9 trit = 1 像素（每通道 3 trit=27 级，27³≈2 万色），162×90 分辨率 */
let rgb27mode = false;
const RGB27_W = 162, RGB27_H = 90;   // 162×90 = 14580 格，16:9
/** 真 1080p 子像素模式：1 格 9 trit = 3 像素（每像素 R/G/B 各 1 trit=3 态），1920×1080 1:1 */
let mode1080 = false;
let ras1080: Tc2Raster1080 | null = null;
/** 真 1080p RGB27 模式：1 格 9 trit = 1 像素（27 级/通道，27³≈2 万色），1920×1080 1:1 */
let mode1080rgb = false;
let ras1080rgb: Tc2Raster1080RGB | null = null;

function draw(): void {
  if (!ras) return;
  if (!rasterCanvas) {
    rasterCanvas = document.createElement("canvas");
    rasterCanvas.width = RASTER_W; rasterCanvas.height = RASTER_H;
    rasterCtx = rasterCanvas.getContext("2d")!;
    rasterImg = rasterCtx.createImageData(RASTER_W, RASTER_H);
  }
  if (mode1080rgb) { draw1080rgb(); return; }
  if (mode1080) { draw1080(); return; }
  if (rgb27mode) {
    drawRgb27();
    return;
  }
  const d = rasterImg!.data;
  for (let row = 0; row < RASTER_H; row++) {
    const rowBase = row * RASTER_W * 4;
    for (let cell = 0; cell < RASTER_COLS; cell++) {
      const word = ras.readWord(row, cell).padStart(9, "0");
      const colBase = cell * 9 * 4;
      for (let t = 0; t < 9; t++) {
        const [r, g, b] = TRIT_COLOR[word[t]] ?? TRIT_COLOR["0"];
        const i = rowBase + colBase + t * 4;
        d[i] = r; d[i + 1] = g; d[i + 2] = b; d[i + 3] = 255;
      }
    }
  }
  rasterCtx!.putImageData(rasterImg!, 0, 0);
  // GPU 最近邻上采样（486×270 → 1920×1080，≈4× 块状，观感与手绘一致）
  const ctx = ($("ras-1080") as HTMLCanvasElement).getContext("2d")!;
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(rasterCanvas, 0, 0, RASTER_W, RASTER_H, 0, 0, MON_W, MON_H);
}

/** 真 1080p 子像素 1:1 渲染：每格 9 trit = 3 像素 ×（R/G/B 各 1 trit 3 态）→ 1920×1080 无放大 */
function draw1080(): void {
  const canvas = $("ras-1080") as HTMLCanvasElement;
  const ctx = canvas.getContext("2d")!;
  const img = ctx.createImageData(1920, 1080);
  const d = img.data;
  const sub = (t: string) => (t === "1" ? 255 : t === "T" ? 128 : 0);   // 子像素 1=全亮 T=半亮 0=暗
  for (let p = 0; p < 691200; p++) {
    const word = ras1080!.readCell(p).padStart(9, "0");
    for (let j = 0; j < 3; j++) {   // 3 像素/格
      const pixelIdx = p * 3 + j;
      const x = pixelIdx % 1920, y = Math.floor(pixelIdx / 1920);
      const i = (y * 1920 + x) * 4;
      d[i] = sub(word[j * 3]); d[i + 1] = sub(word[j * 3 + 1]); d[i + 2] = sub(word[j * 3 + 2]); d[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
}

/** 机器码画 RGB 子像素条纹测试卡（真 1080p，约 14 秒一次性） */
function ras1080Boot(): void {
  if (!ras) { status("❌ 先「⏻ 加电」"); return; }
  mode1080 = false; rgb27mode = false;
  status("⏻ 建真 1080p 机器…（池 3¹³）");
  setTimeout(() => {
    ras1080 = buildRaster1080();
    status("▶ 机器码绘制 1080p 测试卡…（约 14 秒，加宽寻址写满 691,200 格子像素显存）");
    const t0 = performance.now();
    const steps = ras1080.run();
    mode1080 = true;
    draw();
    status(`✅ 机器码画满 1080p（${(steps / 1e6).toFixed(1)}M 条指令 · ${Math.round(performance.now() - t0)}ms）· RGB 子像素条纹 · 1:1 无放大`);
  }, 30);
}

/** Bayer 8×8 有序抖动矩阵（0..63）——规则网点纹理，无误差扩散的随机噪点 */
const BAYER = [
  [0, 32, 8, 40, 2, 34, 10, 42], [48, 16, 56, 24, 50, 18, 58, 26],
  [12, 44, 4, 36, 14, 46, 6, 38], [60, 28, 52, 20, 62, 30, 54, 22],
  [3, 35, 11, 43, 1, 33, 9, 41], [51, 19, 59, 27, 49, 17, 57, 25],
  [15, 47, 7, 39, 13, 45, 5, 37], [63, 31, 55, 23, 61, 29, 53, 21],
];
/** 有序抖动偏置：对像素 i 返回 [-0.5, 0.5) 的归一化阈值 */
function bayerBias(i: number, w: number): number {
  return (BAYER[Math.floor(i / w) % 8][i % 8] + 0.5) / 64 - 0.5;
}

/** 照片 → 1080p 子像素（每像素 R/G/B 各 1 trit 3 态 + Bayer 有序抖动）→ 真 1080p 彩色 */
function uploadPhoto1080(img: HTMLImageElement | HTMLCanvasElement): void {
  if (!ras || !ras1080) { status("❌ 先开 1080p 机器"); return; }
  const W = 1920, H = 1080;
  const c = document.createElement("canvas");
  c.width = W; c.height = H;
  const ctx = c.getContext("2d")!;
  const iw = (img as HTMLImageElement).naturalWidth || img.width;
  const ih = (img as HTMLImageElement).naturalHeight || img.height;
  const scale = Math.max(W / iw, H / ih);
  const dw = iw * scale, dh = ih * scale;
  ctx.drawImage(img, (W - dw) / 2, (H - dh) / 2, dw, dh);
  const px = ctx.getImageData(0, 0, W, H).data;
  // 自适应抖动：平坦区不抖动（取最近色级→均匀无网纹），渐变区才抖动（平滑过渡）
  const tritOf = [[], [], []].map(() => new Array(W * H).fill("0"));
  for (let i = 0; i < W * H; i++) {
    const x = i % W, y = Math.floor(i / W);
    // 局部活动度：与左/上邻的最大通道差（平坦区≈0，边缘/渐变区大）
    let act = 0;
    if (x > 0) {
      act = Math.max(act,
        Math.abs(px[i * 4] - px[(i - 1) * 4]),
        Math.abs(px[i * 4 + 1] - px[(i - 1) * 4 + 1]),
        Math.abs(px[i * 4 + 2] - px[(i - 1) * 4 + 2]));
    }
    if (y > 0) {
      act = Math.max(act,
        Math.abs(px[i * 4] - px[(i - W) * 4]),
        Math.abs(px[i * 4 + 1] - px[(i - W) * 4 + 1]),
        Math.abs(px[i * 4 + 2] - px[(i - W) * 4 + 2]));
    }
    const bias = act > 12 ? bayerBias(i, W) * 110 : 0;   // 平坦区 bias=0 → 最近色级均匀；渐变区才抖
    for (let chn = 0; chn < 3; chn++) {
      const b = px[i * 4 + chn] + bias;
      tritOf[chn][i] = b > 192 ? "1" : b > 64 ? "T" : "0";
    }
  }
  // 3 像素/格写入子像素显存
  for (let p = 0; p < 691200; p++) {
    let trits = "";
    for (let j = 0; j < 3; j++) {
      const pi = p * 3 + j;
      trits += tritOf[0][pi] + tritOf[1][pi] + tritOf[2][pi];
    }
    ras1080.pool.raw.writeRaw(ras1080.pool.raw.indexToAddr(ras1080.fbBase + p), trits);
  }
  mode1080 = true; rgb27mode = false;
  draw();
  status(`🎨 1080p 子像素照片（Bayer 有序抖动 · 规则网点少噪点 · 1920×1080 无放大）`);
}

/** 加载测试照片 → 1080p 子像素彩色 */
function rasPhoto1080(): void {
  const img = new Image();
  img.onload = () => uploadPhoto1080(img);
  img.onerror = () => status("❌ demo_photo.png 加载失败");
  img.src = "./demo_photo.png";
}

/** 真 1080p RGB27 快速路径：level→3trit 串表 + 格串/解码缓存 + 按索引直访（跳过每格地址转换） */
const LEVEL_TRITS: string[] = (() => {
  const a: string[] = [];
  for (let l = -13; l <= 13; l++) a.push(toBalancedTernary(l).padStart(3, "0"));
  return a;
})();
const cellStrCache = new Map<number, string>();     // 打包级三元组 → 9-trit 串
const cellDecodeCache = new Map<string, number>();  // 9-trit 串 → 打包 RGB
let rgb27ImageData: ImageData | null = null;

/** 真 1080p RGB27 1:1 渲染：每格 9 trit = 1 像素（27 级/通道）→ 1920×1080 无放大 */
function draw1080rgb(): void {
  const canvas = $("ras-1080") as HTMLCanvasElement;
  const ctx = canvas.getContext("2d")!;
  if (!rgb27ImageData) rgb27ImageData = ctx.createImageData(1920, 1080);
  const d = rgb27ImageData.data;
  for (let p = 0; p < 2073600; p++) {
    const s = ras1080rgb!.pool.raw.readAt(ras1080rgb!.fbBase + p) ?? "000000000";
    let packed = cellDecodeCache.get(s);
    if (packed === undefined) {
      const t = tritsToPixel(s);
      packed = (t.r << 16) | (t.g << 8) | t.b;
      cellDecodeCache.set(s, packed);
    }
    const i = p * 4;
    d[i] = (packed >> 16) & 255; d[i + 1] = (packed >> 8) & 255; d[i + 2] = packed & 255; d[i + 3] = 255;
  }
  ctx.putImageData(rgb27ImageData, 0, 0);
}

/** 机器码写 1080p RGB27 显存标记（证明加宽寻址到 207 万格显存） */
function ras1080rgbBoot(): void {
  if (!ras) { status("❌ 先「⏻ 加电」"); return; }
  mode1080 = false; rgb27mode = false; mode1080rgb = false;
  status("⏻ 建真 1080p RGB27 机器…（池 3¹⁴）");
  setTimeout(() => {
    ras1080rgb = buildRaster1080rgb();
    const steps = ras1080rgb.run();
    mode1080rgb = true;
    draw();
    status(`✅ 机器码标记写入 1080p RGB27 显存（${steps} 条指令 · 池 3¹⁴=4,782,969 格 · 显存 2,073,600 格）——点「照片」上传内容`);
  }, 30);
}

/** 照片 → 1080p RGB27（27 级/通道 + 微幅抖动，平坦区准色）→ 写满 207 万格显存 */
function uploadPhoto1080rgb(img: HTMLImageElement | HTMLCanvasElement): void {
  if (!ras || !ras1080rgb) { status("❌ 先开 1080p RGB27 机器"); return; }
  const W = 1920, H = 1080;
  const c = document.createElement("canvas");
  c.width = W; c.height = H;
  const ctx = c.getContext("2d")!;
  const iw = (img as HTMLImageElement).naturalWidth || img.width;
  const ih = (img as HTMLImageElement).naturalHeight || img.height;
  const scale = Math.max(W / iw, H / ih);
  const dw = iw * scale, dh = ih * scale;
  ctx.drawImage(img, (W - dw) / 2, (H - dh) / 2, dw, dh);
  const px = ctx.getImageData(0, 0, W, H).data;
  const tQuant = performance.now();
  for (let p = 0; p < W * H; p++) {
    // 27 级/通道量化 + 微幅 Bayer 抖动（±4 级内——27 级间距 9.8，平坦区误差小）
    const bias = bayerBias(p, W) * 8;
    const lr = rgbLevel(px[p * 4] + bias), lg = rgbLevel(px[p * 4 + 1] + bias), lb = rgbLevel(px[p * 4 + 2] + bias);
    const key = (lr + 13) * 729 + (lg + 13) * 27 + (lb + 13);
    let cell = cellStrCache.get(key);
    if (cell === undefined) {
      cell = LEVEL_TRITS[lr + 13] + LEVEL_TRITS[lg + 13] + LEVEL_TRITS[lb + 13];
      cellStrCache.set(key, cell);
    }
    ras1080rgb.pool.raw.writeRawAt(ras1080rgb.fbBase + p, cell);   // 索引直访，跳过地址转换
  }
  const tWrite = performance.now();
  mode1080rgb = true; mode1080 = false; rgb27mode = false;
  draw();
  const tDraw = performance.now();
  status(`🎨 1080p RGB27 照片（27 级/通道 · 1920×1080 无放大）· 量化写池 ${Math.round(tWrite - tQuant)}ms · 渲染 ${Math.round(tDraw - tWrite)}ms`);
}

/** 加载测试照片 → 1080p RGB27 */
function rasPhoto1080rgb(): void {
  const img = new Image();
  img.onload = () => uploadPhoto1080rgb(img);
  img.onerror = () => status("❌ demo_photo.png 加载失败");
  img.src = "./demo_photo.png";
}

function status(s: string): void {
  $("ras-status").textContent = s;
}

/** RGB27 彩色渲染：1 格 9 trit = 1 像素（每通道 3 trit，-13..13 → 0..255），162×90 → GPU 上采样 */
function drawRgb27(): void {
  const d = rasterImg!.data;
  const n = RGB27_W * RGB27_H;
  for (let p = 0; p < n; p++) {
    const v = ras!.pool.raw.read(ras!.pool.raw.indexToAddr(ras!.fbBase + p));
    const word = (v ?? "000000000").padStart(9, "0");
    const r = Math.round((fromBalancedTernary(word.slice(0, 3)) + 13) * 255 / 26);
    const g = Math.round((fromBalancedTernary(word.slice(3, 6)) + 13) * 255 / 26);
    const b = Math.round((fromBalancedTernary(word.slice(6, 9)) + 13) * 255 / 26);
    const row = Math.floor(p / RGB27_W), col = p % RGB27_W;
    // 每像素放大到小画布上的 ~3×3 块（162→486，保持 30fps 小画布路径）
    const x0 = Math.floor(col * RASTER_W / RGB27_W), x1 = Math.floor((col + 1) * RASTER_W / RGB27_W);
    const y0 = Math.floor(row * RASTER_H / RGB27_H), y1 = Math.floor((row + 1) * RASTER_H / RGB27_H);
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
      const i = (y * RASTER_W + x) * 4;
      d[i] = r; d[i + 1] = g; d[i + 2] = b; d[i + 3] = 255;
    }
  }
  rasterCtx!.putImageData(rasterImg!, 0, 0);
  const ctx = ($("ras-1080") as HTMLCanvasElement).getContext("2d")!;
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(rasterCanvas!, 0, 0, RASTER_W, RASTER_H, 0, 0, MON_W, MON_H);
}

/** 照片 → RGB27 彩色（每通道 27 级，27³≈2 万色）写入远显存，切换彩色模式 */
function uploadPhotoRgb27(img: HTMLImageElement | HTMLCanvasElement): void {
  if (!ras) { status("❌ 先「⏻ 加电」"); return; }
  const c = document.createElement("canvas");
  c.width = RGB27_W; c.height = RGB27_H;
  const ctx = c.getContext("2d")!;
  // cover-fit 居中裁剪（保持纵横比）
  const iw = (img as HTMLImageElement).naturalWidth || img.width;
  const ih = (img as HTMLImageElement).naturalHeight || img.height;
  const scale = Math.max(RGB27_W / iw, RGB27_H / ih);
  const dw = iw * scale, dh = ih * scale;
  ctx.drawImage(img, (RGB27_W - dw) / 2, (RGB27_H - dh) / 2, dw, dh);
  const px = ctx.getImageData(0, 0, RGB27_W, RGB27_H).data;
  for (let p = 0; p < RGB27_W * RGB27_H; p++) {
    const i = p * 4;
    const q = (v: number) => Math.round(Math.max(0, Math.min(255, v)) / 255 * 26) - 13;   // 0..255 → -13..13
    const trits = [q(px[i]), q(px[i + 1]), q(px[i + 2])].map((v) => toBalancedTernary(v).padStart(3, "0")).join("");
    ras.pool.raw.writeRaw(ras.pool.raw.indexToAddr(ras.fbBase + p), trits);
  }
  rgb27mode = true;
  mode1080 = false;
  draw();
  status(`🎨 RGB27 彩色（每通道 27 级 · 27³≈2 万色 · ${RGB27_W}×${RGB27_H}）——真实照片颜色`);
}

function boot(): void {
  status("⏻ 建机 + 机器码绘制测试卡…");
  // 让步一帧让状态可见
  setTimeout(() => {
    ras = buildRaster();
    const rounds = ras.run();
    draw();
    const c = tritCounts();
    status(
      `✅ 测试卡已画（${rounds} 片 / ~2.9 万条指令 / 14,580 格 FAR 写远显存）· ` +
      `三态像素 绿=${c.one} 红=${c.T} 暗=${c.zero} · ${RASTER_W}×${RASTER_H} → 1920×1080`);
  }, 30);
}

/** 宿主侧直接写栅格（"图形驱动上传"）：把任意图像量化成三态写进远 FB */
function uploadImage(img: HTMLImageElement | HTMLCanvasElement): void {
  if (!ras) { status("❌ 先「⏻ 加电」"); return; }
  const c = document.createElement("canvas");
  c.width = RASTER_W; c.height = RASTER_H;
  const ctx = c.getContext("2d")!;
  ctx.drawImage(img, 0, 0, RASTER_W, RASTER_H);
  const px = ctx.getImageData(0, 0, RASTER_W, RASTER_H).data;
  for (let row = 0; row < RASTER_H; row++) {
    for (let cell = 0; cell < RASTER_COLS; cell++) {
      let trits = "";
      for (let t = 0; t < 9; t++) {
        const col = cell * 9 + t;
        const i = (row * RASTER_W + col) * 4;
        const lum = 0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2];
        trits += lum > 170 ? "1" : lum > 85 ? "0" : "T";
      }
      ras.pool.raw.writeRaw(ras.pool.raw.indexToAddr(ras.fbBase + row * RASTER_COLS + cell), trits);
    }
  }
  draw();
  const c2 = tritCounts();
  status(`🖼 图像已上传并三态量化到远显存 · 绿=${c2.one} 红=${c2.T} 暗=${c2.zero}`);
}

/** 三态 Floyd–Steinberg 误差扩散抖动：硬阈值三色块 → 三色抖动出丰富灰阶（保持 486×270 分辨率） */
function ditherUpload(img: HTMLImageElement | HTMLCanvasElement): void {
  if (!ras) { status("❌ 先「⏻ 加电」"); return; }
  rgb27mode = false; mode1080 = false;   // 三态抖动 = 三态模式
  const c = document.createElement("canvas");
  c.width = RASTER_W; c.height = RASTER_H;
  const ctx = c.getContext("2d")!;
  // cover-fit：缩放填满并居中裁剪，保持纵横比（防拉伸）
  const iw = (img as HTMLImageElement).naturalWidth || img.width;
  const ih = (img as HTMLImageElement).naturalHeight || img.height;
  const scale = Math.max(RASTER_W / iw, RASTER_H / ih);
  const dw = iw * scale, dh = ih * scale;
  ctx.drawImage(img, (RASTER_W - dw) / 2, (RASTER_H - dh) / 2, dw, dh);
  const px = ctx.getImageData(0, 0, RASTER_W, RASTER_H).data;
  // 自适应三态抖动：平坦区不抖动（最近色级→均匀无网纹），渐变区才抖动
  const trit = new Int8Array(RASTER_W * RASTER_H);
  for (let i = 0; i < trit.length; i++) {
    const x = i % RASTER_W, y = Math.floor(i / RASTER_W);
    let act = 0;
    if (x > 0) act = Math.max(act, Math.abs(px[i * 4] - px[(i - 1) * 4]));
    if (y > 0) act = Math.max(act, Math.abs(px[i * 4] - px[(i - RASTER_W) * 4]));
    const lum = 0.299 * px[i * 4] + 0.587 * px[i * 4 + 1] + 0.114 * px[i * 4 + 2];
    const b = lum + (act > 12 ? bayerBias(i, RASTER_W) * 110 : 0);
    trit[i] = b > 128 ? 1 : b > 64 ? 0 : -1;
  }
  for (let row = 0; row < RASTER_H; row++) {
    for (let cell = 0; cell < RASTER_COLS; cell++) {
      let trits = "";
      for (let t = 0; t < 9; t++) {
        const q = trit[row * RASTER_W + cell * 9 + t];
        trits += q === 1 ? "1" : q === -1 ? "T" : "0";
      }
      ras.pool.raw.writeRaw(ras.pool.raw.indexToAddr(ras.fbBase + row * RASTER_COLS + cell), trits);
    }
  }
  draw();
  const c2 = tritCounts();
  status(`🖼 三态抖动（Bayer 有序 · 规则网点少噪点）· 绿=${c2.one} 红=${c2.T} 暗=${c2.zero}`);
}

/** 内置演示图：程序生成的"日落风景"——有结构有明暗的真实感场景，三态抖动后为海报化照片 */
function demoImage(): void {
  const c = document.createElement("canvas");
  c.width = RASTER_W; c.height = RASTER_H;
  const ctx = c.getContext("2d")!;
  const W = RASTER_W, H = RASTER_H;
  // 天空：上亮暖色渐变
  const sky = ctx.createLinearGradient(0, 0, 0, H * 0.6);
  sky.addColorStop(0, "#ffe9a8");
  sky.addColorStop(0.6, "#ffaa55");
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, W, H * 0.6);
  // 太阳（亮盘）
  ctx.beginPath();
  ctx.arc(W * 0.32, H * 0.30, H * 0.09, 0, Math.PI * 2);
  ctx.fillStyle = "#fff6cc";
  ctx.fill();
  // 云（亮横条）
  ctx.fillStyle = "#fff0c0";
  ctx.fillRect(W * 0.06, H * 0.12, W * 0.42, H * 0.028);
  ctx.fillRect(W * 0.52, H * 0.18, W * 0.36, H * 0.024);
  // 远山（中暗）
  ctx.fillStyle = "#8a6a4a";
  ctx.beginPath();
  ctx.moveTo(0, H * 0.6);
  ctx.lineTo(W * 0.25, H * 0.45);
  ctx.lineTo(W * 0.5, H * 0.6);
  ctx.lineTo(W * 0.72, H * 0.5);
  ctx.lineTo(W, H * 0.62);
  ctx.lineTo(W, H * 0.65);
  ctx.lineTo(0, H * 0.65);
  ctx.closePath();
  ctx.fill();
  // 近山（暗）
  ctx.fillStyle = "#3a3a3a";
  ctx.beginPath();
  ctx.moveTo(0, H * 0.62);
  ctx.lineTo(W * 0.35, H * 0.52);
  ctx.lineTo(W * 0.55, H * 0.62);
  ctx.lineTo(W * 0.82, H * 0.55);
  ctx.lineTo(W, H * 0.63);
  ctx.lineTo(W, H * 0.7);
  ctx.lineTo(0, H * 0.7);
  ctx.closePath();
  ctx.fill();
  // 湖（中暗渐变 + 太阳倒影亮条）
  const lake = ctx.createLinearGradient(0, H * 0.62, 0, H);
  lake.addColorStop(0, "#c98d4a");
  lake.addColorStop(0.4, "#6a4a2a");
  lake.addColorStop(1, "#3a2a1a");
  ctx.fillStyle = lake;
  ctx.fillRect(0, H * 0.62, W, H - H * 0.62);
  ctx.fillStyle = "#ffdd88";
  ctx.fillRect(W * 0.28, H * 0.64, W * 0.1, H * 0.06);
  ditherUpload(c);   // 三态抖动 → 海报化风景照
}

function fileChosen(ev: Event): void {
  const input = ev.target as HTMLInputElement;
  const file = input.files?.[0];
  if (!file) return;
  const img = new Image();
  img.onload = () => ditherUpload(img);   // 上传照片走三态抖动
  img.src = URL.createObjectURL(file);
}

/** 加载项目内测试照片（demo_photo.png）并三态抖动上屏 */
function rasPhoto(): void {
  const img = new Image();
  img.onload = () => ditherUpload(img);
  img.onerror = () => status("❌ demo_photo.png 加载失败");
  img.src = "./demo_photo.png";
}
/** 加载测试照片 → RGB27 彩色模式 */
function rasRgb27(): void {
  const img = new Image();
  img.onload = () => uploadPhotoRgb27(img);
  img.onerror = () => status("❌ demo_photo.png 加载失败");
  img.src = "./demo_photo.png";
}

(window as unknown as Record<string, unknown>).rasBoot = boot;
(window as unknown as Record<string, unknown>).rasDemo = demoImage;
(window as unknown as Record<string, unknown>).rasFile = fileChosen;
(window as unknown as Record<string, unknown>).rasAnim = rasAnim;
(window as unknown as Record<string, unknown>).rasStop = stopAnim;
(window as unknown as Record<string, unknown>).rasDither = ditherUpload;
(window as unknown as Record<string, unknown>).rasPhoto = rasPhoto;
(window as unknown as Record<string, unknown>).rasRgb27 = rasRgb27;
(window as unknown as Record<string, unknown>).ras1080 = ras1080Boot;
(window as unknown as Record<string, unknown>).rasPhoto1080 = rasPhoto1080;
(window as unknown as Record<string, unknown>).ras1080rgb = ras1080rgbBoot;
(window as unknown as Record<string, unknown>).rasPhoto1080rgb = rasPhoto1080rgb;
// 调试钩子：动画机现场（FB 球可见性直接校验，免大画布读取）
(window as unknown as Record<string, unknown>).__ras = () => {
  if (!ras || !("ballPos" in ras)) return null;
  const a = ras as Tc2RasterAnim;
  const p1 = a.ballPos("b1"), p2 = a.ballPos("b2");
  const vis = (p: { r: number; c: number }, colorVal: number) => {
    let n = 0;
    for (let i = 0; i < 9; i++) {
      const v = a.readWord(p.r + i, p.c);
      if (v && fromTritVal(v) === colorVal) n++;
    }
    return n;
  };
  return {
    frameDone: a.frameDone(),
    b1: p1, b1vis: vis(p1, -9841),
    b2: p2, b2vis: vis(p2, 9841),
    fcount, lastStepMs,
  };
};
function fromTritVal(s: string): number {
  let n = 0;
  for (const ch of s) { const d = ch === "0" ? 0 : ch === "1" ? 1 : ch === "T" || ch === "t" ? -1 : NaN; n = n * 3 + d; }
  return n;
}

/** ▶ 动画：机器码弹球（双球位置/反弹全机器算，FAR 画球），rAF 驱动渲染。
 *  每帧只推进 1 个机器帧 + 帧完成握手（runUntilFrame 收敛到 FRAME_DONE==1 才渲染）
 *  → 前台真 60fps、无闪烁；后台 rAF 停摆时 setTimeout 兜底保活。 */
let animRaf: number | null = null;
let animLastRaf = 0;
let fcount = 0;
let lastStepMs = 0;

function rasAnim(): void {
  stopAnim();
  ras = buildRasterAnim();
  status("▶ 机器码弹球动画（rAF · 帧握手防闪烁）…");
  const step = () => {
    if (!ras) return;
    const t0 = performance.now();
    const a = ras as Tc2RasterAnim;
    a.runInst(3);              // 3 条指令离开 frameDone==1（进入下一帧开头）
    a.runUntilFrame();         // 恰好 1 机器帧，收敛到双球已画（帧握手防闪烁）
    draw();
    fcount++;
    lastStepMs = performance.now() - t0;
    animLastRaf = performance.now();
  };
  const rafLoop = () => {
    animRaf = requestAnimationFrame(rafLoop);
    // 门限 15ms：rAF ~16ms/拍 → 每拍都步进；step ~15ms → 可达 ~40fps（>30 目标）
    if (performance.now() - animLastRaf >= 15) step();
  };
  animRaf = requestAnimationFrame(rafLoop);
  // 兜底：rAF 在后台标签停摆时退化为定时驱动，保证动画持续
  const fallback = () => {
    animTimer = window.setTimeout(fallback, 120);
    if (performance.now() - animLastRaf > 500) step();
  };
  animTimer = window.setTimeout(fallback, 120);
}
function stopAnim(): void {
  if (animRaf !== null) { cancelAnimationFrame(animRaf); animRaf = null; }
  if (animTimer !== null) { clearTimeout(animTimer); animTimer = null; }
  if (ras && "ballPos" in ras) {
    const a = ras as Tc2RasterAnim;
    a.runUntilFrame();            // 定格在完整帧（球可见）
    draw();
    const p1 = a.ballPos("b1"), p2 = a.ballPos("b2");
    status(`⏸ 动画已停（定格）· 红(${p1.r},${p1.c}) 绿(${p2.r},${p2.c})`);
  }
}

// 装载即自动加电（机器画测试卡）
boot();

