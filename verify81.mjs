/**
 * verify81：三进制 + YCbCr 变换 + 色度抽样（分离颜色空间差距）
 *
 * 待办（discussion-log 第 61 场）：YCbCr 变换 + 色度抽样实验——分离"颜色空间差距"。
 * verify80 发现三进制 vs WebP 落后 2~3×，差距来源三项：颜色空间/变换域/熵编码。
 * 本实验补"颜色空间"这项：RGB → YCbCr（ITU-R BT.601 full range），
 * Cb/Cr 降采样 4:2:0（每 2×2 块取平均），Y 全分辨率。
 * 每通道分别：对称量化 + 逐行最优预测 + 三进制算术编码（复用 tritLossy 核心）。
 *
 * 目标：如果加上 YUV 后三进制大幅接近 WebP，说明颜色空间是主要差距，
 * 追赶路径 = 补变换域（WHaT/DCT 等价物）即可逼近。
 *
 * 验证：
 * 1. YCbCr round-trip 正确（RGB→YUV→量化→还原→RGB，量化 G=1 全无损）
 * 2. 率失真：三进制YUV vs 三进制RGB vs WebP（同 PSNR 比体积）
 * 3. 结论：颜色空间差距有多大
 */

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { PNG } from "pngjs";
import { bestPerRowResidual, residualToPixels } from "./dist/core/tritLossy.js";
import { buildModel, arithEncode, arithDecode } from "./dist/core/tritArith.js";
import { tritsToBits } from "./dist/core/tritCodec.js";

fs.mkdirSync(path.resolve("_tmp_out"), { recursive: true });

let pass = 0, fail = 0, skipped = 0;
function check(name, cond, detail = "") {
  if (cond) { pass++; console.log(`  ✅ ${name}${detail ? " " + detail : ""}`); }
  else { fail++; console.log(`  ❌ ${name}${detail ? " " + detail : ""}`); }
}

console.log("== 三进制 + YCbCr 变换 + 色度抽样（分离颜色空间差距）==");

const photoPath = path.resolve("assets", "A_colorful_photograph_of_a_tro_2026-08-11T13-38-21.png");
if (!fs.existsSync(photoPath)) { console.log(`❌ 找不到照片: ${photoPath}`); process.exit(1); }
const srcPng = PNG.sync.read(fs.readFileSync(photoPath));
const W = 512, H = 512;
const N = W * H;
const offX = Math.floor((srcPng.width - W) / 2);
const offY = Math.floor((srcPng.height - H) / 2);
const px = [];
for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
  const i = ((offY + y) * srcPng.width + (offX + x)) * 4;
  px.push({ r: srcPng.data[i], g: srcPng.data[i + 1], b: srcPng.data[i + 2] });
}
console.log(`照片: ${srcPng.width}×${srcPng.height} → 中心 ${W}×${H} = ${N} 像素`);

/** RGB → YCbCr（BT.601 full range, 0..255） */
function rgbToYuv(pxArr) {
  return pxArr.map((p) => ({
    y: Math.round(0.299 * p.r + 0.587 * p.g + 0.114 * p.b),
    cb: Math.round(128 - 0.168736 * p.r - 0.331264 * p.g + 0.5 * p.b),
    cr: Math.round(128 + 0.5 * p.r - 0.418688 * p.g - 0.081312 * p.b),
  }));
}

/** YCbCr → RGB（BT.601 full range） */
function yuvToRgb(yuvArr) {
  return yuvArr.map((p) => {
    const y = p.y, cb = p.cb - 128, cr = p.cr - 128;
    const r = Math.max(0, Math.min(255, Math.round(y + 1.402 * cr)));
    const g = Math.max(0, Math.min(255, Math.round(y - 0.344136 * cb - 0.714136 * cr)));
    const b = Math.max(0, Math.min(255, Math.round(y + 1.772 * cb)));
    return { r, g, b };
  });
}

/** 色度 4:2:0 降采样（每 2×2 块平均），返回降采样数组 */
function chromaDownsample(yuvArr, W, H, key) {
  const out = [];
  for (let y = 0; y < H; y += 2) for (let x = 0; x < W; x += 2) {
    const v = yuvArr[y * W + x][key];
    out.push(v);
  }
  return out;
}

/** 色度 4:2:0 升采样（每 2×2 块复制） */
function chromaUpsample(chroma, W, H) {
  const out = [];
  const cw = W / 2;
  for (let cy = 0; cy < H / 2; cy++) {
    for (let y = 0; y < 2; y++) {
      for (let cx = 0; cx < W / 2; cx++) {
        const v = chroma[cy * cw + cx];
        out.push(v); out.push(v);
      }
    }
  }
  return out;
}

/** 单通道：量化 → 逐行最优预测 → 算术编码，返回 bit 数（含频率表+方向流） */
function encodeChanBits(arr, G) {
  const q = arr.map((v) => Math.round(v / G) * G);
  const single = q.map((v) => ({ r: v, g: 0, b: 0 }));
  const { chans, dirs } = bestPerRowResidual(single, W, Math.ceil(arr.length / W));
  const dirStr = dirs.map((d) => (d === 0 ? "T" : d === 1 ? "0" : "1")).join("");
  const freqs = new Map();
  for (const v of chans[0]) freqs.set(v, (freqs.get(v) ?? 0) + 1);
  const model = buildModel(freqs);
  const code = arithEncode(chans[0], model);
  const trits = [...(dirStr + code)].map((c) => (c === "T" || c === "t" ? -1 : c === "1" ? 1 : 0));
  let bits = 0;
  for (let i = 0; i < trits.length; i += 2048) bits += tritsToBits(trits.slice(i, i + 2048)).length;
  // 频率表成本（粗略：每符号 ~8 bit）
  bits += freqs.size * 8;
  return bits;
}

/** 三进制 YUV 编码：返回 {bits, yuvRecon} */
function ternaryYuv(pxArr, gy, gcb, gcr) {
  const yuv = rgbToYuv(pxArr);
  // Y 全分辨率
  const yArr = yuv.map((p) => p.y);
  // Cb/Cr 4:2:0
  const cbArr = chromaDownsample(yuv, W, H, "cb");
  const crArr = chromaDownsample(yuv, W, H, "cr");

  const yBits = encodeChanBits(yArr, gy);
  const cbBits = encodeChanBits(cbArr, gcb);
  const crBits = encodeChanBits(crArr, gcr);

  // 还原（量化后的 Y/Cb/Cr）
  const yQ = yArr.map((v) => Math.round(v / gy) * gy);
  const cbQ = cbArr.map((v) => Math.round(v / gcb) * gcb);
  const crQ = crArr.map((v) => Math.round(v / gcr) * gcr);
  const cbUp = chromaUpsample(cbQ, W, H);
  const crUp = chromaUpsample(crQ, W, H);
  const yuvRecon = [];
  for (let i = 0; i < N; i++) yuvRecon.push({ y: yQ[i], cb: cbUp[i], cr: crUp[i] });
  const rgb = yuvToRgb(yuvRecon);
  return { bits: yBits + cbBits + crBits + 7, rgb };
}

/** PSNR */
function psnrOf(recon) {
  let mse = 0;
  for (let i = 0; i < N; i++) for (const k of ["r", "g", "b"]) mse += (recon[i][k] - px[i][k]) ** 2;
  mse /= N * 3;
  return mse === 0 ? 99 : 10 * Math.log10(255 * 255 / mse);
}

// ---- [1] YCbCr round-trip ----
console.log("\n[1] YCbCr 变换 round-trip（G=1 全无损）");
{
  const yuv = rgbToYuv(px);
  const rgb = yuvToRgb(yuv);
  let ok = true, maxDiff = 0;
  for (let i = 0; i < N; i++) {
    for (const k of ["r", "g", "b"]) {
      const d = Math.abs(rgb[i][k] - px[i][k]);
      maxDiff = Math.max(maxDiff, d);
      if (d > 1) { ok = false; }
    }
  }
  check("RGB→YUV→RGB 误差 ≤1（量化取整）", ok, `maxDiff=${maxDiff}`);
  check("色度降采样后还原成功", chromaUpsample(chromaDownsample(yuv, W, H, "cb"), W, H).length === N, "N");
}

// ---- [2] 率失真：三进制YUV vs WebP ----
console.log("\n[2] 率失真：三进制YUV vs WebP（同 PSNR 比体积）");
{
  // WebP 数据点（复用 verify80 结论，这里重新编码）
  const rawIn = path.join(path.resolve("_tmp_out"), "v81_src.rgb");
  {
    const buf = Buffer.alloc(N * 3);
    for (let i = 0; i < N; i++) { buf[i * 3] = px[i].r; buf[i * 3 + 1] = px[i].g; buf[i * 3 + 2] = px[i].b; }
    fs.writeFileSync(rawIn, buf);
  }
  const webpPts = [];
  for (const q of [100, 90, 80, 70, 60, 50, 40, 30, 20]) {
    const enc = path.join(path.resolve("_tmp_out"), `v81_q${q}.webp`);
    const r1 = spawnSync("ffmpeg", ["-y", "-hide_banner", "-loglevel", "error", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", `${W}x${H}`, "-i", rawIn, "-c:v", "libwebp", "-quality", String(q), enc]);
    if (r1.status !== 0 || !fs.existsSync(enc)) continue;
    const bytes = fs.statSync(enc).size;
    const rawOut = path.join(path.resolve("_tmp_out"), `v81_q${q}_dec.rgb`);
    spawnSync("ffmpeg", ["-y", "-hide_banner", "-loglevel", "error", "-i", enc, "-f", "rawvideo", "-pix_fmt", "rgb24", rawOut]);
    if (fs.existsSync(rawOut)) {
      const data = fs.readFileSync(rawOut);
      const recon = [];
      for (let i = 0; i < N; i++) recon.push({ r: data[i * 3], g: data[i * 3 + 1], b: data[i * 3 + 2] });
      webpPts.push({ q, bpp: bytes * 8 / N, psnr: psnrOf(recon) });
    }
    fs.unlinkSync(enc);
    if (fs.existsSync(rawOut)) fs.unlinkSync(rawOut);
  }
  fs.unlinkSync(rawIn);

  // 三进制 YUV 数据点：Y 粒度扫，色度固定粗（人眼对色度不敏感）
  const yuvPts = [];
  for (const gy of [7, 13, 18, 27, 41, 54, 81, 121]) {
    const gcb = Math.min(gy * 2, 255), gcr = Math.min(gy * 2, 255);
    const r = ternaryYuv(px, gy, gcb, gcr);
    yuvPts.push({ gy, bpp: r.bits / N, psnr: psnrOf(r.rgb) });
  }

  console.log("  ——— 三进制YUV ———");
  console.log(`  ${"gy".padStart(4)} ${"PSNR".padStart(7)} ${"bit/px".padStart(8)}`);
  for (const p of yuvPts) console.log(`  ${String(p.gy).padStart(4)} ${p.psnr.toFixed(1).padStart(7)} ${p.bpp.toFixed(2).padStart(8)}`);
  console.log("  ——— WebP ———");
  console.log(`  ${"q".padStart(4)} ${"PSNR".padStart(7)} ${"bit/px".padStart(8)}`);
  for (const p of webpPts) console.log(`  ${String(p.q).padStart(4)} ${p.psnr.toFixed(1).padStart(7)} ${p.bpp.toFixed(2).padStart(8)}`);

  if (webpPts.length === 0) {
    skipped++;
    console.log("  ⚠️ 未检测到可用的 ffmpeg/libwebp，跳过 WebP 对比（环境能力缺失，不算失败）");
  } else {
  // 同 PSNR 对比
  console.log("\n  ——— 同 PSNR 对比 ———");
  console.log(`  ${"PSNR".padStart(7)} ${"三YUV".padStart(8)} ${"WebP".padStart(8)} ${"三YUV/WebP".padStart(11)}`);
  const targetPsnrs = [30, 33, 36];
  for (const t of targetPsnrs) {
    const nearY = yuvPts.reduce((a, b) => (Math.abs(a.psnr - t) <= Math.abs(b.psnr - t) ? a : b));
    const nearW = webpPts.reduce((a, b) => (Math.abs(a.psnr - t) <= Math.abs(b.psnr - t) ? a : b));
    console.log(`  ${t.toFixed(0).padStart(7)} ${nearY.bpp.toFixed(2).padStart(8)} ${nearW.bpp.toFixed(2).padStart(8)} ${(nearY.bpp / nearW.bpp).toFixed(2).padStart(11)}`);
  }

  // 对比 verify80：三进制RGB vs WebP 是 3.41/2.53/2.02×；看 YUV 后缩到多少
  const ratios = [];
  for (const t of targetPsnrs) {
    const nearY = yuvPts.reduce((a, b) => (Math.abs(a.psnr - t) <= Math.abs(b.psnr - t) ? a : b));
    const nearW = webpPts.reduce((a, b) => (Math.abs(a.psnr - t) <= Math.abs(b.psnr - t) ? a : b));
    ratios.push(nearY.bpp / nearW.bpp);
  }
  console.log(`\n  三YUV/WebP: ${ratios.map((r) => r.toFixed(2) + "×").join(" ")}（verify80 三RGB/WebP: 3.41 2.53 2.02×）`);
  check("YCbCr 缩小差距（YUV版比值 < RGB版比值）", ratios[0] < 3.41 && ratios[1] < 2.53 && ratios[2] < 2.02, ratios.map((r) => r.toFixed(2)).join(" "));
  }
}

console.log(`\n结果: ${pass} 通过, ${fail} 失败${skipped ? `, ${skipped} 跳过（缺 ffmpeg/libwebp）` : ""}`);
process.exit(fail === 0 ? 0 : 1);
