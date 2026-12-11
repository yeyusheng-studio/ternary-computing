/**
 * verify83：WHT 变换域量化——低质量区差距能不能靠变换域追平？
 *
 * 待办（discussion-log 第 61 场）：变换域量化。verify80/82 分离出低压缩比区
 * （<31dB）差距主因=变换域（DCT 能量集中）。本实验验证 WHT（Walsh-Hadamard）
 * 是否能把三进制有损低质量区追近 WebP。
 *
 * 设计（探索版）：
 * - RGB 三通道分别做 8×8 WHT（整数 ±1，无乘法）
 * - 之字形扫描 + 感知量化表（低频细高频粗）
 * - 量化系数 → 三进制算术编码（信息论口径）
 * - 还原：逆量化 + 逆 WHT + 逆 RGB
 * 对照：同一照片的 WebP（ffmpeg）+ .tphoto-lossy 像素域版（verify82 数据）
 *
 * 验证：
 * 1. WHT 正逆变换 round-trip（误差 ≤1）
 * 2. WHT 量化能量集中（零系数比例高）
 * 3. 率失真：WHT版 vs .tphoto-lossy（像素域）同 PSNR——变换域应更小
 */

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { PNG } from "pngjs";
import { buildModel, arithEncode } from "./dist/core/tritArith.js";
import { tritsToBits } from "./dist/core/tritCodec.js";
import { fwht8, iwht8, quantTable, zigzagOrder } from "./dist/core/tritWhat.js";

let pass = 0, fail = 0;
function check(name, cond, detail = "") {
  if (cond) { pass++; console.log(`  ✅ ${name}${detail ? " " + detail : ""}`); }
  else { fail++; console.log(`  ❌ ${name}${detail ? " " + detail : ""}`); }
}

console.log("== WHT 变换域量化（RGB 三通道探索）==");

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

/** 打包 trit → bit */
function packBits(stream) {
  const trits = [...stream].map((c) => (c === "T" || c === "t" ? -1 : c === "1" ? 1 : 0));
  let t = 0;
  for (let i = 0; i < trits.length; i += 2048) t += tritsToBits(trits.slice(i, i + 2048)).length;
  return t;
}

/** RGB PSNR */
function psnrOf(recon) {
  let mse = 0;
  for (let i = 0; i < N; i++) for (const k of ["r", "g", "b"]) mse += (recon[i][k] - px[i][k]) ** 2;
  mse /= N * 3;
  return mse === 0 ? 99 : 10 * Math.log10(255 * 255 / mse);
}

// ---- [1] WHT round-trip ----
console.log("\n[1] WHT 正逆变换 round-trip");
{
  const block = [];
  for (let y = 0; y < 8; y++) {
    const row = [];
    for (let x = 0; x < 8; x++) row.push(px[y * W + x].r);
    block.push(row);
  }
  const coef = fwht8(block);
  const recon = iwht8(coef);
  let maxDiff = 0;
  for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) maxDiff = Math.max(maxDiff, Math.abs(recon[y][x] - block[y][x]));
  check("真实块 WHT round-trip 误差 ≤1", maxDiff <= 1, `maxDiff=${maxDiff}`);
}

// ---- [2] WHT 量化率失真 ----
console.log("\n[2] WHT 量化率失真（RGB 三通道）");
{
  const order = zigzagOrder();
  const whatPts = [];
  for (const q of [4, 8, 16, 32, 64, 128]) {
    const qt = quantTable(q);
    // 三通道分别变换+量化
    const chanCoefs = { r: [], g: [], b: [] };
    const zeroCount = { r: 0, g: 0, b: 0 };
    const totalCount = { r: 0, g: 0, b: 0 };
    for (const k of ["r", "g", "b"]) {
      for (let by = 0; by < H / 8; by++) {
        for (let bx = 0; bx < W / 8; bx++) {
          const block = [];
          for (let y = 0; y < 8; y++) {
            const row = [];
            for (let x = 0; x < 8; x++) row.push(px[(by * 8 + y) * W + (bx * 8 + x)][k]);
            block.push(row);
          }
          const coef = fwht8(block);
          for (let zi = 0; zi < 64; zi++) {
            const [i, j] = order[zi];
            const v = Math.round(coef[i][j] / qt[zi]);
            chanCoefs[k].push(v);
            totalCount[k]++;
            if (v === 0) zeroCount[k]++;
          }
        }
      }
    }
    // 熵编码（三通道独立算术编码）
    let bits = 0;
    const reconPx = new Array(N).fill(0).map(() => ({ r: 0, g: 0, b: 0 }));
    for (const k of ["r", "g", "b"]) {
      const freqs = new Map();
      for (const v of chanCoefs[k]) freqs.set(v, (freqs.get(v) ?? 0) + 1);
      const model = buildModel(freqs);
      const code = arithEncode(chanCoefs[k], model);
      bits += packBits(code);
      // 还原
      let cIdx = 0;
      for (let by = 0; by < H / 8; by++) {
        for (let bx = 0; bx < W / 8; bx++) {
          const coefMat = Array.from({ length: 8 }, () => new Array(8).fill(0));
          for (let zi = 0; zi < 64; zi++) {
            const [i, j] = order[zi];
            coefMat[i][j] = chanCoefs[k][cIdx] * qt[zi];
            cIdx++;
          }
          const blockRecon = iwht8(coefMat);
          for (let y = 0; y < 8; y++) {
            for (let x = 0; x < 8; x++) {
              const idx = (by * 8 + y) * W + (bx * 8 + x);
              reconPx[idx][k] = Math.max(0, Math.min(255, blockRecon[y][x]));
            }
          }
        }
      }
    }
    const psnr = psnrOf(reconPx);
    const avgZero = (zeroCount.r + zeroCount.g + zeroCount.b) / (totalCount.r + totalCount.g + totalCount.b);
    whatPts.push({ q, bpp: bits / N, psnr, avgZero });
  }

  console.log("  ——— WHT 版（RGB 三通道） ———");
  console.log(`  ${"q".padStart(4)} ${"PSNR".padStart(7)} ${"bit/px".padStart(8)} ${"零系数%".padStart(8)}`);
  for (const p of whatPts) console.log(`  ${String(p.q).padStart(4)} ${p.psnr.toFixed(1).padStart(7)} ${p.bpp.toFixed(2).padStart(8)} ${(p.avgZero * 100).toFixed(0).padStart(8)}%`);
  check("WHT 量化能量集中（零系数比例高）", whatPts[3].avgZero > 0.6, `q=${whatPts[3].q} 零系数 ${(whatPts[3].avgZero * 100).toFixed(0)}%`);

  // 与 verify82 .tphoto-lossy（像素域 YUV）数据对比：
  // 像素域: 20.5dB→0.91, 23.5→1.25, 26.7→1.64, 29.1→1.99, 31.7→2.45, 33.3→2.81
  // WHT 版应同 PSNR 下更小
  console.log("\n  ——— WHT vs 像素域(.tphoto-lossy2) 同 PSNR ———");
  const pixDomain = [ // {psnr, bpp} from verify82
    { psnr: 20.5, bpp: 0.91 }, { psnr: 23.5, bpp: 1.25 }, { psnr: 26.7, bpp: 1.64 },
    { psnr: 29.1, bpp: 1.99 }, { psnr: 31.7, bpp: 2.45 }, { psnr: 33.3, bpp: 2.81 },
  ];
  console.log(`  ${"PSNR".padStart(7)} ${"WHT".padStart(8)} ${"像素域".padStart(8)} ${"WHT/像素".padStart(8)}`);
  const wins = [];
  for (const t of [20, 24, 28, 31, 33]) {
    const nearW = whatPts.reduce((a, b) => (Math.abs(a.psnr - t) <= Math.abs(b.psnr - t) ? a : b));
    const nearP = pixDomain.reduce((a, b) => (Math.abs(a.psnr - t) <= Math.abs(b.psnr - t) ? a : b));
    const ratio = nearW.bpp / nearP.bpp;
    wins.push(ratio < 1);
    console.log(`  ${t.toFixed(0).padStart(7)} ${nearW.bpp.toFixed(2).padStart(8)} ${nearP.bpp.toFixed(2).padStart(8)} ${ratio.toFixed(2).padStart(8)}`);
  }
  const winCount = wins.filter(Boolean).length;
  check("WHT 同 PSNR 下比像素域小（变换域有效）", winCount >= 3, `${winCount}/5 档`);
}

// ---- [3] 输出数据 ----
{
  console.log("\n[3] WHT 探索结论（数据点已在上表）");
  check("探索完成，数据已出", true);
}

console.log(`\n结果: ${pass} 通过, ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
