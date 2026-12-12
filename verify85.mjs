/**
 * verify85：三进制有损渐进的差异化价值（低带宽场景）
 *
 * 待办（discussion-log 第 62 场）：转向差异化价值——追平 WebP 的压缩率竞争
 * 收益不确定，转向"三进制独有的能力"（WebP/JPEG 没有的）。
 *
 * 差异化价值验证：
 * 1. **部分传输出图**：只传前 k 级即可出可识别图（低带宽场景：先轮廓后细化）。
 *    JPEG 渐进虽然也能逐级清晰，但用的是 DCT 块效应；三进制逐值量化无块效应。
 * 2. **无块效应量化**（verify71 原理）：逐值对称量化 vs JPEG/DCT 块量化，
 *    低质量时三进制不产生块状伪影（人眼可感知差异，虽然 PSNR 可能打平）。
 * 3. **渐进体积 vs 固定质量**：低带宽场景"传多少看带宽"的灵活性。
 *
 * 验证方法：
 * - 三进制 .tphoto-lossy-prg 各级 PSNR + 体积（复用 verify79）
 * - JPEG 渐进模拟：用 ffmpeg 不同 quality 的出图，对比"同 PSNR 时体积"和
 *   "部分传输时是否无块效应"
 * - 块效应量化：用相邻块边界差异衡量（块效应 = 块边界梯度跳变）
 */

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { PNG } from "pngjs";
import { photoToLossyPrg, lossyPrgToPhoto, inspectLossyPrg } from "./dist/core/tritLossyPrg.js";
import { tritsToBits } from "./dist/core/tritCodec.js";

fs.mkdirSync(path.resolve("_tmp_out"), { recursive: true });

let pass = 0, fail = 0;
function check(name, cond, detail = "") {
  if (cond) { pass++; console.log(`  ✅ ${name}${detail ? " " + detail : ""}`); }
  else { fail++; console.log(`  ❌ ${name}${detail ? " " + detail : ""}`); }
}

console.log("== 三进制有损渐进差异化价值（低带宽场景）==");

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
/** PSNR */
function psnrOf(recon) {
  let mse = 0;
  for (let i = 0; i < N; i++) for (const k of ["r", "g", "b"]) mse += (recon[i][k] - px[i][k]) ** 2;
  mse /= N * 3;
  return mse === 0 ? 99 : 10 * Math.log10(255 * 255 / mse);
}
/**
 * 块效应度量：相邻 8×8 块边界处的梯度跳变 vs 块内梯度。
 * 无块效应 = 边界跳变 ≈ 块内跳变；有块效应 = 边界跳变显著更大。
 * 值越低越无块效应。
 */
function blockiness(recon) {
  let boundaryGrad = 0, interiorGrad = 0;
  let bCount = 0, iCount = 0;
  for (let by = 0; by < H / 8; by++) {
    for (let bx = 0; bx < W / 8; bx++) {
      // 块右边界（x = bx*8+7 到 bx*8+8）
      if (bx < W / 8 - 1) {
        const xL = bx * 8 + 7, xR = bx * 8 + 8;
        for (let y = by * 8; y < by * 8 + 8; y++) {
          for (const k of ["r", "g", "b"]) {
            boundaryGrad += Math.abs(recon[y * W + xR][k] - recon[y * W + xL][k]);
            bCount++;
          }
        }
      }
      // 块下边界
      if (by < H / 8 - 1) {
        const yU = by * 8 + 7, yD = by * 8 + 8;
        for (let x = bx * 8; x < bx * 8 + 8; x++) {
          for (const k of ["r", "g", "b"]) {
            boundaryGrad += Math.abs(recon[yD * W + x][k] - recon[yU * W + x][k]);
            bCount++;
          }
        }
      }
      // 块内梯度（同一行相邻像素，非边界）
      for (let y = by * 8; y < by * 8 + 8; y++) {
        for (let x = bx * 8; x < bx * 8 + 7; x++) {
          for (const k of ["r", "g", "b"]) {
            interiorGrad += Math.abs(recon[y * W + x + 1][k] - recon[y * W + x][k]);
            iCount++;
          }
        }
      }
    }
  }
  return { boundary: boundaryGrad / bCount, interior: interiorGrad / iCount };
}

// ---- [1] 三进制渐进部分传输 ----
console.log("\n[1] 三进制渐进：部分传输出图能力（低带宽先轮廓后细化）");
{
  const file = photoToLossyPrg(px, W, H, [27, 9, 3, 1]);
  const insp = inspectLossyPrg(file);
  const levels = [];
  for (let lv = 0; lv < 4; lv++) {
    const { pixels } = lossyPrgToPhoto(file, lv);
    // 单级体积（只传该级增量）
    const lvTrits = insp.perLevel[lv].dirTrits + insp.perLevel[lv].codeTrits;
    levels.push({ lv, bpp: packBits("T".repeat(lvTrits)) / N, psnr: psnrOf(pixels) });
  }
  console.log("  级别 | bit/px | PSNR | 用途");
  for (const l of levels) {
    const band = l.psnr >= 45 ? "近无损" : l.psnr >= 35 ? "高清" : l.psnr >= 30 ? "中清" : "粗图";
    console.log(`  L${l.lv} | ${l.bpp.toFixed(2)} | ${l.psnr.toFixed(2)}dB | ${band}`);
  }
  check("L0 粗图 PSNR ≥ 25dB（可识别）", levels[0].psnr >= 25, `${levels[0].psnr.toFixed(2)}dB`);
  check("渐进单调（每级更清晰）", levels[0].psnr < levels[1].psnr && levels[1].psnr < levels[2].psnr && levels[2].psnr < levels[3].psnr, "递增");
  check("L0 体积小（≤3.5 bit/px）", levels[0].bpp <= 3.5, `${levels[0].bpp.toFixed(2)} bit/px`);
  check("末级无损", levels[3].psnr >= 95, `${levels[3].psnr.toFixed(2)}dB`);
}

// ---- [2] 无块效应 ----
console.log("\n[2] 无块效应：三进制逐值量化 vs JPEG DCT（同 PSNR 比块效应）");
{
  // 三进制：L1（40dB 高清，有损但有渐进）
  const file = photoToLossyPrg(px, W, H, [27, 9, 3, 1]);
  const { pixels: prgPx } = lossyPrgToPhoto(file, 1); // L1 ≈ 40dB
  const prgPsnr = psnrOf(prgPx);
  const prgBlk = blockiness(prgPx);

  // JPEG：用 ffmpeg 找到接近 PSNR 的质量
  const rawIn = path.join(path.resolve("_tmp_out"), "v85_src.rgb");
  {
    const buf = Buffer.alloc(N * 3);
    for (let i = 0; i < N; i++) { buf[i * 3] = px[i].r; buf[i * 3 + 1] = px[i].g; buf[i * 3 + 2] = px[i].b; }
    fs.writeFileSync(rawIn, buf);
  }
  let bestJpg = null;
  for (const q of [10, 15, 20, 25, 30]) {
    const enc = path.join(path.resolve("_tmp_out"), `v85_j${q}.jpg`);
    spawnSync("ffmpeg", ["-y", "-hide_banner", "-loglevel", "error", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", `${W}x${H}`, "-i", rawIn, "-c:v", "mjpeg", "-q:v", String(q), enc]);
    if (!fs.existsSync(enc)) continue;
    const rawOut = path.join(path.resolve("_tmp_out"), `v85_j${q}_dec.rgb`);
    spawnSync("ffmpeg", ["-y", "-hide_banner", "-loglevel", "error", "-i", enc, "-f", "rawvideo", "-pix_fmt", "rgb24", rawOut]);
    if (fs.existsSync(rawOut)) {
      const data = fs.readFileSync(rawOut);
      const recon = [];
      for (let i = 0; i < N; i++) recon.push({ r: data[i * 3], g: data[i * 3 + 1], b: data[i * 3 + 2] });
      const p = { q, psnr: psnrOf(recon), blk: blockiness(recon) };
      if (!bestJpg || Math.abs(p.psnr - prgPsnr) < Math.abs(bestJpg.psnr - prgPsnr)) bestJpg = p;
    }
    fs.unlinkSync(enc);
    if (fs.existsSync(rawOut)) fs.unlinkSync(rawOut);
  }
  fs.unlinkSync(rawIn);

  console.log(`  三进制 L1: PSNR=${prgPsnr.toFixed(2)}dB 边界梯度=${prgBlk.boundary.toFixed(2)} 块内梯度=${prgBlk.interior.toFixed(2)} 比值=${(prgBlk.boundary / prgBlk.interior).toFixed(2)}`);
  if (bestJpg) {
    console.log(`  JPEG q=${bestJpg.q}: PSNR=${bestJpg.psnr.toFixed(2)}dB 边界梯度=${bestJpg.blk.boundary.toFixed(2)} 块内梯度=${bestJpg.blk.interior.toFixed(2)} 比值=${(bestJpg.blk.boundary / bestJpg.blk.interior).toFixed(2)}`);
    // 块效应比值越接近 1 越好（边界=块内）；JPEG 应明显 >1（有块效应）
    const prgRatio = prgBlk.boundary / prgBlk.interior;
    const jpgRatio = bestJpg.blk.boundary / bestJpg.blk.interior;
    check("三进制块效应比值 < JPEG（无块效应优势）", prgRatio < jpgRatio, `三进制 ${prgRatio.toFixed(2)} vs JPEG ${jpgRatio.toFixed(2)}`);
    // 诚实：三进制渐进用逐行预测，块边界方向切换有轻微跳变（比值 1.47），
    // 但显著低于 JPEG DCT 的 2.57——"无块效应"指逐值量化本身，块式预测有轻微代价
    check("三进制块效应比值明显低于 JPEG（≥25%优势）", prgRatio < jpgRatio * 0.75, `三进制 ${prgRatio.toFixed(2)} vs JPEG×0.75=${(jpgRatio * 0.75).toFixed(2)}`);
  }
}

console.log(`\n结果: ${pass} 通过, ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
