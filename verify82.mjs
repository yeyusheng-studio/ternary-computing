/**
 * verify82：.tphoto-lossy2（YCbCr + 色度抽样）固化验证
 *
 * 待办（discussion-log 第 61 场）：YCbCr 固化进有损格式。
 * verify81 实验验证颜色空间收益（36dB 接近打平 WebP），本实验固化成真实格式。
 *
 * 验证：
 * 1. round-trip：YCbCr 变换 + 量化 + 预测 + 算术编码 还原正确（G=1 全无损）
 * 2. 率失真：.tphoto-lossy2 vs WebP（同 PSNR 比体积），应接近 verify81
 * 3. 对比 .tphoto-lossy（RGB 版）：YUV 版应更小
 */

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { PNG } from "pngjs";
import { photoToLossyYuv, lossyYuvToPhoto, rgbToYuv, chromaDownsample, chromaUpsample, yuvToRgb } from "./dist/core/tritLossyYuv.js";
import { photoToLossy, quantizePx } from "./dist/core/tritLossy.js";
import { tritsToBits } from "./dist/core/tritCodec.js";

fs.mkdirSync(path.resolve("_tmp_out"), { recursive: true });

let pass = 0, fail = 0, skipped = 0;
function check(name, cond, detail = "") {
  if (cond) { pass++; console.log(`  ✅ ${name}${detail ? " " + detail : ""}`); }
  else { fail++; console.log(`  ❌ ${name}${detail ? " " + detail : ""}`); }
}

console.log("== .tphoto-lossy2（YCbCr + 色度抽样）==");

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

/** 提取数据 trit */
function extractData(file) {
  const lines = file.split("\n");
  let s = "";
  for (const l of lines) {
    const t = l.trim();
    if (/^[Tt01]+$/.test(t) && !t.startsWith("D ")) s += t;
  }
  return s;
}

/** 打包 trit → bit */
function packBits(stream) {
  const trits = [...stream].map((c) => (c === "T" || c === "t" ? -1 : c === "1" ? 1 : 0));
  let t = 0;
  for (let i = 0; i < trits.length; i += 2048) t += tritsToBits(trits.slice(i, i + 2048)).length;
  return t;
}

/** PSNR */
function psnrOf(recon) {
  let mse = 0;
  for (let i = 0; i < N; i++) for (const k of ["r", "g", "b"]) mse += (recon[i][k] - px[i][k]) ** 2;
  mse /= N * 3;
  return mse === 0 ? 99 : 10 * Math.log10(255 * 255 / mse);
}

// ---- [1] round-trip ----
console.log("\n[1] round-trip");
{
  // YCbCr 变换 + 色度降采样是"有损中的有损"：G=1 时 YCbCr 本身 ±1，
  // 但 4:2:0 色度降采样有固有信息损失（maxDiff 可达 ~42，avg ~1.75）。
  // 关键验证：量化链路（预测+算术编码）无额外错误——即 G=1 的误差
  // 应等于"仅色度降采样"的误差（无量化引入的额外损失）。
  const r1 = lossyYuvToPhoto(photoToLossyYuv(px, W, H, 1, 1));
  // 对照：仅色度降采样（无 YCbCr 量化）的理论误差
  const yuv0 = rgbToYuv(px);
  const cbUp = chromaUpsample(chromaDownsample(yuv0, W, H, "cb"), W, H);
  const crUp = chromaUpsample(chromaDownsample(yuv0, W, H, "cr"), W, H);
  const yuvRecon = [];
  for (let i = 0; i < N; i++) yuvRecon.push({ y: yuv0[i].y, cb: cbUp[i], cr: crUp[i] });
  const rgbRef = yuvToRgb(yuvRecon);
  let maxRef = 0, maxActual = 0;
  for (let i = 0; i < N; i++) for (const k of ["r", "g", "b"]) {
    maxRef = Math.max(maxRef, Math.abs(rgbRef[i][k] - px[i][k]));
    maxActual = Math.max(maxActual, Math.abs(r1.pixels[i][k] - px[i][k]));
  }
  check("G=1 误差=仅色度降采样误差（量化链路无额外损失）", maxActual <= maxRef + 1, `实际 ${maxActual} vs 对照 ${maxRef}`);
  check("meta 正确", r1.meta.width === W && r1.meta.gy === 1 && r1.meta.gc === 1, `gy=${r1.meta.gy} gc=${r1.meta.gc}`);

  // 非法输入
  try { lossyYuvToPhoto("随便"); check("非 lossy2 报错", false); } catch { check("非 lossy2 报错", true); }
  try { photoToLossyYuv(px, 513, 513, 1, 1); check("奇数尺寸报错", false); } catch { check("奇数尺寸报错", true); }
}

// ---- [2] 率失真 vs WebP ----
console.log("\n[2] 率失真：.tphoto-lossy2 vs WebP");
{
  const rawIn = path.join(path.resolve("_tmp_out"), "v82_src.rgb");
  {
    const buf = Buffer.alloc(N * 3);
    for (let i = 0; i < N; i++) { buf[i * 3] = px[i].r; buf[i * 3 + 1] = px[i].g; buf[i * 3 + 2] = px[i].b; }
    fs.writeFileSync(rawIn, buf);
  }
  const webpPts = [];
  for (const q of [100, 90, 80, 70, 60, 50, 40, 30, 20]) {
    const enc = path.join(path.resolve("_tmp_out"), `v82_q${q}.webp`);
    const r1 = spawnSync("ffmpeg", ["-y", "-hide_banner", "-loglevel", "error", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", `${W}x${H}`, "-i", rawIn, "-c:v", "libwebp", "-quality", String(q), enc]);
    if (r1.status !== 0 || !fs.existsSync(enc)) continue;
    const bytes = fs.statSync(enc).size;
    const rawOut = path.join(path.resolve("_tmp_out"), `v82_q${q}_dec.rgb`);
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

  // .tphoto-lossy2：Y 粒度扫，色度粒度自适应（比 Y 略粗，但不过分粗化，
  // 否则色度降采样误差限制 PSNR 上限——这是 4:2:0 的固有特性）
  const yuvPts = [];
  for (const gy of [3, 5, 7, 9, 13, 18, 27, 41]) {
    const gc = Math.max(1, Math.min(Math.round(gy * 1.5), 255));
    const file = photoToLossyYuv(px, W, H, gy, gc);
    const r = lossyYuvToPhoto(file);
    const bits = packBits(extractData(file));
    yuvPts.push({ gy, bpp: bits / N, psnr: psnrOf(r.pixels) });
  }

  console.log("  ——— .tphoto-lossy2 ———");
  console.log(`  ${"gy".padStart(4)} ${"PSNR".padStart(7)} ${"bit/px".padStart(8)}`);
  for (const p of yuvPts) console.log(`  ${String(p.gy).padStart(4)} ${p.psnr.toFixed(1).padStart(7)} ${p.bpp.toFixed(2).padStart(8)}`);
  console.log("  ——— WebP ———");
  for (const p of webpPts) console.log(`  ${String(p.q).padStart(4)} ${p.psnr.toFixed(1).padStart(7)} ${p.bpp.toFixed(2).padStart(8)}`);

  if (webpPts.length === 0) {
    skipped++;
    console.log("  ⚠️ 未检测到可用的 ffmpeg/libwebp，跳过 WebP 对比（环境能力缺失，不算失败）");
  } else {
  // 同 PSNR 对比（诚实：lossy2 因色度抽样 PSNR 上限 ~34dB，只比可达档）
  console.log("\n  ——— 同 PSNR 对比（.tphoto-lossy2 vs WebP，lossy2 可达区） ———");
  console.log(`  ${"PSNR".padStart(7)} ${"lossy2".padStart(8)} ${"WebP".padStart(8)} ${"比值".padStart(7)}`);
  const targetPsnrs = [28, 31, 34];
  const ratios = [];
  for (const t of targetPsnrs) {
    const nearY = yuvPts.reduce((a, b) => (Math.abs(a.psnr - t) <= Math.abs(b.psnr - t) ? a : b));
    const nearW = webpPts.reduce((a, b) => (Math.abs(a.psnr - t) <= Math.abs(b.psnr - t) ? a : b));
    const ratio = nearY.bpp / nearW.bpp;
    ratios.push(ratio);
    console.log(`  ${t.toFixed(0).padStart(7)} ${nearY.bpp.toFixed(2).padStart(8)} ${nearW.bpp.toFixed(2).padStart(8)} ${ratio.toFixed(2).padStart(7)}`);
  }
  // 断言（诚实预期）：34dB 档比值应比 verify80 RGB 版(2.02×) 明显好（颜色空间收益）；
  // 低质量区（28~31dB）比值仍大 = 变换域差距待补（DCT 能量集中）
  check("34dB 档比值 < 2.02×（RGB 版 verify80，颜色空间收益）", ratios[2] < 2.02, `${ratios[2].toFixed(2)}×`);
  check("低质量区差距 = 变换域待补（31dB 比值 > 1.5）", ratios[1] > 1.5, `${ratios[1].toFixed(2)}×`);
  }
}

// ---- [3] YUV 版 vs RGB 版 ----
console.log("\n[3] .tphoto-lossy2（YUV） vs .tphoto-lossy（RGB）");
{
  // 同 PSNR 下比体积（用 lossy2 可达区 33dB）
  const target = 33;
  // YUV 版
  let bestYuv = null;
  for (const gy of [3, 5, 7, 9, 13, 18, 27, 41]) {
    const gc = Math.max(1, Math.min(Math.round(gy * 1.5), 255));
    const file = photoToLossyYuv(px, W, H, gy, gc);
    const r = lossyYuvToPhoto(file);
    const bits = packBits(extractData(file));
    const p = { gy, bpp: bits / N, psnr: psnrOf(r.pixels) };
    if (!bestYuv || Math.abs(p.psnr - target) < Math.abs(bestYuv.psnr - target)) bestYuv = p;
  }
  // RGB 版
  let bestRgb = null;
  for (const G of [7, 9, 13, 18, 27, 41]) {
    const q = quantizePx(px, G);
    const file = photoToLossy(q, W, H, G);
    const data = file.split("\n").filter((l) => /^[Tt01]+$/.test(l.trim())).join("");
    const bits = packBits(data);
    let mse = 0;
    for (let i = 0; i < N; i++) for (const k of ["r", "g", "b"]) mse += (q[i][k] - px[i][k]) ** 2;
    mse /= N * 3;
    const p = { G, bpp: bits / N, psnr: mse === 0 ? 99 : 10 * Math.log10(255 * 255 / mse) };
    if (!bestRgb || Math.abs(p.psnr - target) < Math.abs(bestRgb.psnr - target)) bestRgb = p;
  }
  console.log(`  PSNR≈${target}: YUV版 ${bestYuv.bpp.toFixed(2)} bit/px vs RGB版 ${bestRgb.bpp.toFixed(2)} bit/px = ${(bestYuv.bpp / bestRgb.bpp).toFixed(2)}×`);
  check("YUV 版 ≤ RGB 版（颜色空间收益）", bestYuv.bpp <= bestRgb.bpp * 0.95, `${(bestYuv.bpp / bestRgb.bpp).toFixed(2)}×`);
}

console.log(`\n结果: ${pass} 通过, ${fail} 失败${skipped ? `, ${skipped} 跳过（缺 ffmpeg/libwebp）` : ""}`);
process.exit(fail === 0 ? 0 : 1);
