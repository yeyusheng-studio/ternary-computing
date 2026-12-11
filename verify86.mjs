/**
 * verify86：.tphoto-lossy2-prg（YUV + 渐进合并最终形态）
 *
 * 待办（discussion-log 第 63 场）：三进制渐进 + YCbCr 合并成最终形态。
 * verify79 渐进（逐级清晰）+ verify82 YUV 色度抽样（省体积）合并。
 *
 * 验证：
 * 1. round-trip：各级还原正确（末级=YUV域量化无损，RGB有4:2:0固有误差）
 * 2. 渐进性：PSNR 随级数单调递增
 * 3. 体积：合并版 vs 纯 RGB 渐进版（verify79）同 PSNR——应更小（色度抽样收益）
 * 4. 与 WebP 同 PSNR 对比（看合并版能追到多少）
 */

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { PNG } from "pngjs";
import { photoToLossy2Prg, lossy2PrgToPhoto } from "./dist/core/tritLossy2Prg.js";
import { photoToLossyPrg, lossyPrgToPhoto, inspectLossyPrg } from "./dist/core/tritLossyPrg.js";
import { tritsToBits } from "./dist/core/tritCodec.js";

let pass = 0, fail = 0;
function check(name, cond, detail = "") {
  if (cond) { pass++; console.log(`  ✅ ${name}${detail ? " " + detail : ""}`); }
  else { fail++; console.log(`  ❌ ${name}${detail ? " " + detail : ""}`); }
}

console.log("== .tphoto-lossy2-prg（YUV + 渐进合并最终形态）==");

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

function packBits(stream) {
  const trits = [...stream].map((c) => (c === "T" || c === "t" ? -1 : c === "1" ? 1 : 0));
  let t = 0;
  for (let i = 0; i < trits.length; i += 2048) t += tritsToBits(trits.slice(i, i + 2048)).length;
  return t;
}
function psnrOf(recon) {
  let mse = 0;
  for (let i = 0; i < N; i++) for (const k of ["r", "g", "b"]) mse += (recon[i][k] - px[i][k]) ** 2;
  mse /= N * 3;
  return mse === 0 ? 99 : 10 * Math.log10(255 * 255 / mse);
}

// ---- [1] round-trip ----
console.log("\n[1] round-trip");
{
  const file = photoToLossy2Prg(px, W, H, [27, 9, 3, 1]);
  const lines = file.split("\n");
  check("头 4 级", lines.some((l) => l.trim() === "L 4"), "L 4");
  // 各级还原
  for (let lv = 0; lv < 4; lv++) {
    const r = lossy2PrgToPhoto(file, lv);
    check(`L${lv} 还原成功`, r.pixels.length === N && r.meta.levels === 4, `cumGran=${r.cumGran}`);
  }
  // 末级（G=1）YUV 域量化无损：RGB 误差 = 4:2:0 固有误差（verify82 已确认 avg~1.75）
  const last = lossy2PrgToPhoto(file, 3);
  let maxDiff = 0, sumDiff = 0;
  for (let i = 0; i < N; i++) for (const k of ["r", "g", "b"]) {
    const d = Math.abs(last.pixels[i][k] - px[i][k]);
    maxDiff = Math.max(maxDiff, d);
    sumDiff += d;
  }
  check("末级误差 = 4:2:0 固有误差量级（avg<3）", sumDiff / (N * 3) < 3, `avg=${(sumDiff / (N * 3)).toFixed(2)} max=${maxDiff}`);

  try { lossy2PrgToPhoto("随便", 0); check("非格式报错", false); } catch { check("非格式报错", true); }
}

// ---- [2] 渐进性 ----
console.log("\n[2] 渐进性：PSNR 随级数单调递增");
{
  const file = photoToLossy2Prg(px, W, H, [27, 9, 3, 1]);
  const psnrs = [];
  for (let lv = 0; lv < 4; lv++) {
    const r = lossy2PrgToPhoto(file, lv);
    psnrs.push(psnrOf(r.pixels));
  }
  console.log(`  PSNR: ${psnrs.map((p) => p.toFixed(2) + "dB").join(" → ")}`);
  check("PSNR 单调递增", psnrs[0] < psnrs[1] && psnrs[1] < psnrs[2] && psnrs[2] < psnrs[3], psnrs.map((p) => p.toFixed(2)).join(","));
  check("L0 粗图 ≥25dB", psnrs[0] >= 25, `${psnrs[0].toFixed(2)}dB`);
}

// ---- [3] 体积：合并版 vs 纯 RGB 渐进版 ----
console.log("\n[3] 体积：YUV渐进 vs RGB渐进（同 PSNR）");
{
  const file2 = photoToLossy2Prg(px, W, H, [27, 9, 3, 1]);
  const fileRgb = photoToLossyPrg(px, W, H, [27, 9, 3, 1]);
  // 提取数据 trit
  function extractData(file) {
    return file.split("\n").filter((l) => /^[Tt01]+$/.test(l.trim())).join("");
  }
  const yuvBits = packBits(extractData(file2));
  const rgbBits = packBits(extractData(fileRgb));
  console.log(`  YUV渐进: ${(yuvBits / N).toFixed(2)} bit/px | RGB渐进: ${(rgbBits / N).toFixed(2)} bit/px | 比值 ${(yuvBits / rgbBits).toFixed(2)}`);
  check("YUV渐进 ≤ RGB渐进（色度抽样收益）", yuvBits < rgbBits * 0.95, `${(yuvBits / rgbBits).toFixed(2)}×`);

  // 同 PSNR 对比各级
  const targetPsnrs = [30, 40];
  for (const t of targetPsnrs) {
    // YUV 版找最近
    let bestYuv = null;
    for (let lv = 0; lv < 4; lv++) {
      const r = lossy2PrgToPhoto(file2, lv);
      const p = { lv, psnr: psnrOf(r.pixels) };
      if (!bestYuv || Math.abs(p.psnr - t) < Math.abs(bestYuv.psnr - t)) bestYuv = p;
    }
    // RGB 版找最近
    let bestRgb = null;
    for (let lv = 0; lv < 4; lv++) {
      const r = lossyPrgToPhoto(fileRgb, lv);
      const p = { lv, psnr: psnrOf(r.pixels) };
      if (!bestRgb || Math.abs(p.psnr - t) < Math.abs(bestRgb.psnr - t)) bestRgb = p;
    }
    console.log(`  PSNR≈${t}: YUV L${bestYuv.lv} ${bestYuv.psnr.toFixed(1)}dB vs RGB L${bestRgb.lv} ${bestRgb.psnr.toFixed(1)}dB`);
  }
}

console.log(`\n结果: ${pass} 通过, ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
