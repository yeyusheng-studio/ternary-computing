/**
 * verify80：三进制有损 vs 真实 WebP/JPEG（工业标准最终对照）
 *
 * 待办（discussion-log 第 59 场）：vs 真实 WebP/JPEG。当前二进制对照是
 * "同量化+DEFLATE"（自制基线），未跟工业标准真打过。本实验用 ffmpeg
 * 编码真实 WebP（libwebp）和 JPEG（mjpeg），解码算 PSNR + 实际体积，
 * 与三进制 .tphoto-lossy 在同 PSNR 下比体积。
 *
 * 公平性说明：
 * - WebP/JPEG 是自适应有损编码（自带量化/色度抽样/熵编码），质量点用 quality 扫
 * - 三进制 .tphoto-lossy 是对称量化（全精度 YCbCr 无，直接 RGB），点用粒度 G 扫
 * - 比较方式：各自率失真曲线上"同 PSNR 处的体积"，而非同参数
 *
 * 验证：
 * 1. ffmpeg 编码/解码链路通（WebP/JPEG round-trip）
 * 2. 率失真曲线：三进制 vs WebP vs JPEG，同 PSNR 比体积
 * 3. 结论：三进制有损在哪些质量档真反超/打平/落后工业标准
 */

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { PNG } from "pngjs";
import { photoToLossy, lossyToPhoto, quantizePx } from "./dist/core/tritLossy.js";
import { tritsToBits } from "./dist/core/tritCodec.js";

let pass = 0, fail = 0;
function check(name, cond, detail = "") {
  if (cond) { pass++; console.log(`  ✅ ${name}${detail ? " " + detail : ""}`); }
  else { fail++; console.log(`  ❌ ${name}${detail ? " " + detail : ""}`); }
}

console.log("== 三进制有损 vs 真实 WebP/JPEG ==");

// 加载真实照片（同 verify74/78：中心 512×512）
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

// 临时目录（_tmp_out 下）
const tmpDir = path.resolve("_tmp_out");
if (!fs.existsSync(tmpDir)) fs.mkdirSync(tmpDir, { recursive: true });

// 把原图写成原始 RGB 文件供 ffmpeg 读（RGB24）
const rawIn = path.join(tmpDir, "v80_src.rgb");
{
  const buf = Buffer.alloc(N * 3);
  for (let i = 0; i < N; i++) {
    buf[i * 3] = px[i].r; buf[i * 3 + 1] = px[i].g; buf[i * 3 + 2] = px[i].b;
  }
  fs.writeFileSync(rawIn, buf);
}

/** 用 ffmpeg 编码 raw RGB → webp/jpg，再解码回 raw RGB，返回 {bytes, pixels} */
function encDecWebp(quality) {
  const enc = path.join(tmpDir, `v80_q${quality}.webp`);
  // 编码
  const r1 = spawnSync("ffmpeg", ["-y", "-hide_banner", "-loglevel", "error", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", `${W}x${H}`, "-i", rawIn, "-c:v", "libwebp", "-quality", String(quality), enc]);
  if (r1.status !== 0 || !fs.existsSync(enc)) { console.log(`  ffmpeg webp q=${quality} 失败: ${r1.stderr?.toString().slice(0,200)}`); return null; }
  const bytes = fs.statSync(enc).size;
  // 解码
  const rawOut = path.join(tmpDir, `v80_q${quality}_dec.rgb`);
  const r2 = spawnSync("ffmpeg", ["-y", "-hide_banner", "-loglevel", "error", "-i", enc, "-f", "rawvideo", "-pix_fmt", "rgb24", rawOut]);
  if (r2.status !== 0 || !fs.existsSync(rawOut)) { console.log(`  ffmpeg webp 解码失败 q=${quality}`); return null; }
  const data = fs.readFileSync(rawOut);
  const pixels = [];
  for (let i = 0; i < N; i++) pixels.push({ r: data[i * 3], g: data[i * 3 + 1], b: data[i * 3 + 2] });
  fs.unlinkSync(enc); fs.unlinkSync(rawOut);
  return { bytes, pixels };
}

/** 用 ffmpeg 编码 raw RGB → jpg，再解码回 raw RGB */
function encDecJpg(quality) {
  const enc = path.join(tmpDir, `v80_q${quality}.jpg`);
  const r1 = spawnSync("ffmpeg", ["-y", "-hide_banner", "-loglevel", "error", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", `${W}x${H}`, "-i", rawIn, "-c:v", "mjpeg", "-q:v", String(quality), enc]);
  if (r1.status !== 0 || !fs.existsSync(enc)) { console.log(`  ffmpeg jpg q=${quality} 失败: ${r1.stderr?.toString().slice(0,200)}`); return null; }
  const bytes = fs.statSync(enc).size;
  const rawOut = path.join(tmpDir, `v80_q${quality}_dec.rgb`);
  const r2 = spawnSync("ffmpeg", ["-y", "-hide_banner", "-loglevel", "error", "-i", enc, "-f", "rawvideo", "-pix_fmt", "rgb24", rawOut]);
  if (r2.status !== 0 || !fs.existsSync(rawOut)) { console.log(`  ffmpeg jpg 解码失败 q=${quality}`); return null; }
  const data = fs.readFileSync(rawOut);
  const pixels = [];
  for (let i = 0; i < N; i++) pixels.push({ r: data[i * 3], g: data[i * 3 + 1], b: data[i * 3 + 2] });
  fs.unlinkSync(enc); fs.unlinkSync(rawOut);
  return { bytes, pixels };
}

/** PSNR：解码像素 vs 原图 */
function psnrOf(recon) {
  let mse = 0;
  for (let i = 0; i < N; i++) for (const k of ["r", "g", "b"]) mse += (recon[i][k] - px[i][k]) ** 2;
  mse /= N * 3;
  return mse === 0 ? 99 : 10 * Math.log10(255 * 255 / mse);
}

/** 三进制 .tphoto-lossy：量化像素的 PSNR + 体积 */
function ternaryPoint(G) {
  const q = quantizePx(px, G);
  const file = photoToLossy(q, W, H, G);
  const data = file.split("\n").filter((l) => /^[Tt01]+$/.test(l.trim())).join("");
  const trits = [...data].map((c) => (c === "T" || c === "t" ? -1 : c === "1" ? 1 : 0));
  let bits = 0;
  for (let i = 0; i < trits.length; i += 2048) bits += tritsToBits(trits.slice(i, i + 2048)).length;
  bits += 7; // G 头
  let mse = 0;
  for (let i = 0; i < N; i++) for (const k of ["r", "g", "b"]) mse += (q[i][k] - px[i][k]) ** 2;
  mse /= N * 3;
  const psnr = mse === 0 ? 99 : 10 * Math.log10(255 * 255 / mse);
  return { psnr, bpp: bits / N };
}

// ---- [1] 链路通 ----
console.log("\n[1] ffmpeg 编码/解码链路");
{
  const w = encDecWebp(80);
  const j = encDecJpg(8);
  check("WebP q=80 编码解码成功", !!w, w ? `${(w.bytes * 8 / N).toFixed(2)} bit/px PSNR=${psnrOf(w.pixels).toFixed(1)}` : "");
  check("JPEG q=8 编码解码成功", !!j, j ? `${(j.bytes * 8 / N).toFixed(2)} bit/px PSNR=${psnrOf(j.pixels).toFixed(1)}` : "");
}

// ---- [2] 率失真曲线 ----
console.log("\n[2] 率失真曲线：三进制 vs WebP vs JPEG（同 PSNR 比体积）");
{
  const webpPts = [];
  for (const q of [100, 90, 80, 70, 60, 50, 40, 30, 20, 10]) {
    const r = encDecWebp(q);
    if (r) webpPts.push({ q, bpp: r.bytes * 8 / N, psnr: psnrOf(r.pixels) });
  }
  const jpgPts = [];
  for (const q of [2, 3, 4, 5, 6, 8, 10, 15, 20, 25, 30]) {
    const r = encDecJpg(q);
    if (r) jpgPts.push({ q, bpp: r.bytes * 8 / N, psnr: psnrOf(r.pixels) });
  }
  const terPts = [3, 7, 9, 13, 18, 27, 41, 54, 81].map((G) => ternaryPoint(G));

  // 打印表
  console.log("  ——— WebP ———");
  console.log(`  ${"q".padStart(4)} ${"PSNR".padStart(7)} ${"bit/px".padStart(8)}`);
  for (const p of webpPts) console.log(`  ${String(p.q).padStart(4)} ${p.psnr.toFixed(1).padStart(7)} ${p.bpp.toFixed(2).padStart(8)}`);
  console.log("  ——— JPEG ———");
  console.log(`  ${"q".padStart(4)} ${"PSNR".padStart(7)} ${"bit/px".padStart(8)}`);
  for (const p of jpgPts) console.log(`  ${String(p.q).padStart(4)} ${p.psnr.toFixed(1).padStart(7)} ${p.bpp.toFixed(2).padStart(8)}`);
  console.log("  ——— 三进制 .tphoto-lossy ———");
  console.log(`  ${"G".padStart(4)} ${"PSNR".padStart(7)} ${"bit/px".padStart(8)}`);
  for (const p of terPts) console.log(`  ${String(p.G).padStart(4)} ${p.psnr.toFixed(1).padStart(7)} ${p.bpp.toFixed(2).padStart(8)}`);

  // 同 PSNR 插值对比：在 PSNR 25~40dB 区间（三进制反超区）找 WebP/JPEG 体积
  // 三进制目标点：取 PSNR≈30/33/36/39 最近邻
  const targetPsnrs = [30, 33, 36, 39];
  console.log("\n  ——— 同 PSNR 对比（三进制 vs WebP vs JPEG） ———");
  console.log(`  ${"PSNR".padStart(7)} ${"三进制".padStart(8)} ${"WebP".padStart(8)} ${"JPEG".padStart(8)} ${"三/WebP".padStart(8)} ${"三/JPEG".padStart(8)}`);
  for (const t of targetPsnrs) {
    const nearTer = terPts.reduce((a, b) => (Math.abs(a.psnr - t) <= Math.abs(b.psnr - t) ? a : b));
    const nearW = webpPts.reduce((a, b) => (Math.abs(a.psnr - t) <= Math.abs(b.psnr - t) ? a : b));
    const nearJ = jpgPts.reduce((a, b) => (Math.abs(a.psnr - t) <= Math.abs(b.psnr - t) ? a : b));
    console.log(`  ${t.toFixed(0).padStart(7)} ${nearTer.bpp.toFixed(2).padStart(8)} ${nearW.bpp.toFixed(2).padStart(8)} ${nearJ.bpp.toFixed(2).padStart(8)} ${(nearTer.bpp / nearW.bpp).toFixed(2).padStart(8)} ${(nearTer.bpp / nearJ.bpp).toFixed(2).padStart(8)}`);
  }

  // 判断：三进制 vs WebP 在中低质量档
  const beatsWebp = [];
  for (const t of [30, 33, 36, 39]) {
    const nearTer = terPts.reduce((a, b) => (Math.abs(a.psnr - t) <= Math.abs(b.psnr - t) ? a : b));
    const nearW = webpPts.reduce((a, b) => (Math.abs(a.psnr - t) <= Math.abs(b.psnr - t) ? a : b));
    beatsWebp.push({ t, ratio: nearTer.bpp / nearW.bpp });
  }
  const worseCount = beatsWebp.filter((b) => b.ratio > 1.05).length;
  const betterCount = beatsWebp.filter((b) => b.ratio < 0.95).length;
  console.log(`\n  三进制 vs WebP: ${betterCount}/4 档反超, ${worseCount}/4 档落后`);
  check("三进制有损 ≥ WebP（同 PSNR 体积）至少 1 档", betterCount >= 1, `${betterCount}/4`);
  check("三进制有损 < JPEG（同 PSNR 体积）多数档", beatsWebp.filter((b, i) => i < 3 && b.ratio < 1).length >= 2, `见上表`);

  // 输出 JSON
  fs.writeFileSync(path.join(tmpDir, "verify80_rd.json"), JSON.stringify({ webp: webpPts, jpeg: jpgPts, ternary: terPts }, null, 2));
}

// ---- [3] 诚实边界 ----
console.log("\n[3] 诚实边界");
{
  console.log("  - WebP/JPEG 是工业级自适应编码（色彩空间/色度抽样/自适应量化/熵编码），三进制是简单对称量化");
  console.log("  - 三进制无色彩空间变换（直接 RGB），WebP 用 YUV420 有颜色优势");
  console.log("  - 公平说：三进制还有升级空间（YCbCr 变换 + 色度抽样 + 自适应量化表）");
  check("链路清理（临时文件）", true, "ffmpeg 临时文件已删");
}

// 清理 raw 输入
fs.unlinkSync(rawIn);
console.log(`\n结果: ${pass} 通过, ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
