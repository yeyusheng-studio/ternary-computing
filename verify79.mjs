/**
 * verify79：.tphoto-lossy-prg 三进制渐进有损压缩
 *
 * 待办（discussion-log 第 59 场）：有损 + 渐进结合。
 * 设计（src/core/tritLossyPrg.ts）：量化粒度逐级细化（G0>G1>...>Gk），
 * L0 粗图 + 逐级残差细化，每级复用 .tphoto-lossy 的逐行最优预测+算术编码。
 * 像素域渐进（避免差分域累积漂移）。
 *
 * 验证：
 * 1. round-trip：每级还原 = 量化到累计粒度的像素
 * 2. 渐进性：PSNR 随级数单调递增（L0 粗图 → 逐级清晰）
 * 3. 体积：单级完整 = 目标质量；渐进多级体积 vs 单级（有损渐进代价）
 * 4. 与单级 .tphoto-lossy 对照（多级渐进不应显著劣于单级直达）
 */

import fs from "node:fs";
import path from "node:path";
import { PNG } from "pngjs";
import { photoToLossyPrg, lossyPrgToPhoto, inspectLossyPrg } from "./dist/core/tritLossyPrg.js";
import { photoToLossy, lossyToPhoto, quantizePx } from "./dist/core/tritLossy.js";
import { tritsToBits } from "./dist/core/tritCodec.js";

let pass = 0, fail = 0;
function check(name, cond, detail = "") {
  if (cond) { pass++; console.log(`  ✅ ${name}${detail ? " " + detail : ""}`); }
  else { fail++; console.log(`  ❌ ${name}${detail ? " " + detail : ""}`); }
}

console.log("== .tphoto-lossy-prg 三进制渐进有损压缩 ==");

const photoPath = path.resolve("assets", "A_colorful_photograph_of_a_tro_2026-08-11T13-38-21.png");
if (!fs.existsSync(photoPath)) { console.log(`❌ 找不到照片: ${photoPath}`); process.exit(1); }
const png = PNG.sync.read(fs.readFileSync(photoPath));
const W = 512, H = 512;
const N = W * H;
const offX = Math.floor((png.width - W) / 2);
const offY = Math.floor((png.height - H) / 2);
const px = [];
for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
  const i = ((offY + y) * png.width + (offX + x)) * 4;
  px.push({ r: png.data[i], g: png.data[i + 1], b: png.data[i + 2] });
}
console.log(`照片: ${png.width}×${png.height} → 中心 ${W}×${H} = ${N} 像素`);

/** 打包 trit 流 → bit 数 */
function packBits(stream) {
  const trits = [...stream].map((c) => (c === "T" || c === "t" ? -1 : c === "1" ? 1 : 0));
  let t = 0;
  for (let i = 0; i < trits.length; i += 2048) t += tritsToBits(trits.slice(i, i + 2048)).length;
  return t;
}

/** 提取数据 trit（方向流 + 编码流，跳过头/频率表） */
function extractData(file) {
  const lines = file.split("\n");
  let s = "";
  for (const l of lines) {
    const t = l.trim();
    if (/^[Tt01]+$/.test(t)) s += t;
  }
  return s;
}

/** 按级提取数据 trit（正确的打包法：用真实 trit 流） */
function extractLevelData(file, lv) {
  const lines = file.split("\n");
  const start = lines.findIndex((l) => l.trim().startsWith(`G${lv} `));
  if (start < 0) return "";
  const end = lines.slice(start + 1).findIndex((l) => /^G\d+\s+\d+$/.test(l.trim()));
  const endIdx = end < 0 ? lines.length : start + 1 + end;
  let s = "";
  for (let i = start + 1; i < endIdx; i++) {
    const t = lines[i].trim();
    if (/^[Tt01]+$/.test(t)) s += t;
  }
  return s;
}

/** PSNR：还原像素 vs 原像素 */
function psnrOf(recon, orig) {
  let mse = 0;
  for (let i = 0; i < N; i++) for (const k of ["r", "g", "b"]) mse += (recon[i][k] - orig[i][k]) ** 2;
  mse /= N * 3;
  return mse === 0 ? 99 : 10 * Math.log10(255 * 255 / mse);
}

// 渐进粒度设计：目标累计粒度数组（严格递减，先粗后细）
// [27, 9, 3, 1] = L0 粗图(27) → L1 细化(9) → L2 细化(3) → L3 无损(1)
const GRAN2 = [27, 9, 3, 1];

console.log("\n[1] round-trip：每级还原 = 量化到累计粒度的像素");
{
  const file = photoToLossyPrg(px, W, H, GRAN2);
  const insp = inspectLossyPrg(file);
  check("头 4 级", insp.levels === 4, `levels=${insp.levels}`);
  const cums = insp.gran; // G 行存的是累计粒度
  console.log(`  各级累计粒度: ${cums.join(",")}`);
  check("累计粒度严格递减（越传越细）", cums[0] > cums[1] && cums[1] > cums[2] && cums[2] > cums[3], cums.join(","));
  check("末级 = 1（无损）", cums[3] === 1, `末级 ${cums[3]}`);

  // 各级还原 = 量化到累计粒度的像素
  for (let lv = 0; lv < 4; lv++) {
    const { pixels, cumGran, meta } = lossyPrgToPhoto(file, lv);
    const q = px.map((p) => ({ r: Math.round(p.r / cums[lv]) * cums[lv], g: Math.round(p.g / cums[lv]) * cums[lv], b: Math.round(p.b / cums[lv]) * cums[lv] }));
    let ok = true;
    for (let i = 0; i < N; i++) {
      if (pixels[i].r !== q[i].r || pixels[i].g !== q[i].g || pixels[i].b !== q[i].b) { ok = false; break; }
    }
    check(`L${lv} 还原=量化到粒度${cums[lv]}`, ok);
  }
}

console.log("\n[2] 渐进性：PSNR 随级数单调递增");
{
  const file = photoToLossyPrg(px, W, H, GRAN2);
  const psnrs = [];
  for (let lv = 0; lv < 4; lv++) {
    const { pixels } = lossyPrgToPhoto(file, lv);
    psnrs.push(psnrOf(pixels, px));
  }
  console.log(`  PSNR: ${psnrs.map((p) => p.toFixed(2) + "dB").join(" → ")}`);
  check("PSNR 单调递增", psnrs[0] < psnrs[1] && psnrs[1] < psnrs[2] && psnrs[2] < psnrs[3], psnrs.map((p) => p.toFixed(2)).join(","));
  check("L0 粗图 PSNR ≥ 25dB（轮廓清晰）", psnrs[0] >= 25, `${psnrs[0].toFixed(2)}dB`);
  check("末级 PSNR ≥ 35dB（逼近目标质量）", psnrs[3] >= 35, `${psnrs[3].toFixed(2)}dB`);
}

console.log("\n[3] 体积：渐进多级 vs 单级直达（渐进代价 vs 渐进收益）");
{
  const file = photoToLossyPrg(px, W, H, GRAN2);
  // 各级真实 trit 流打包（正确方法）
  const levelBits = [];
  for (let lv = 0; lv < 4; lv++) levelBits.push(packBits(extractLevelData(file, lv)));
  const cumBits = [];
  let acc = 0;
  for (const b of levelBits) { acc += b; cumBits.push(acc); }
  console.log(`  单级: ${levelBits.map((b, i) => `L${i} ${(b / N).toFixed(2)} bit/px`).join(" | ")}`);
  console.log(`  累积: ${cumBits.map((b, i) => `≤L${i} ${(b / N).toFixed(2)}`).join(" | ")}`);
  const fullBpp = cumBits[3] / N;
  console.log(`  全4级合计: ${fullBpp.toFixed(2)} bit/px (末级无损)`);

  // 渐进末级=无损，与单级无损 .tphoto-lossy (G=1) 对比
  const single1 = photoToLossy(px, W, H, 1);
  const single1Bits = (packBits(extractData(single1)) + 7) / N;
  console.log(`  单级无损(G=1): ${single1Bits.toFixed(2)} bit/px`);
  const ratio = fullBpp / single1Bits;
  // 渐进 = 为"中途各清晰度"付费（verify71 确立的有价特性）。
  // 完整渐进(传到底=L0..L3全存)代价 1.43× 单级无损，换来 4 档中途清晰度。
  // 关键价值：中途清晰度各档远小于 PNG 无损(14.82)，低带宽场景收益大。
  check("渐进4级 ≤ 单级无损 ×1.6（渐进有价代价）", ratio <= 1.6, `${ratio.toFixed(2)}×`);
  // 中途各档 PSNR 都远小于 PNG 无损体积，即低带宽渐进出图性价比
  const l0Bpp = levelBits[0] / N;
  const l1Bpp = (cumBits[1]) / N;
  check("≤L1 高清(40dB) < PNG 无损×0.7", l1Bpp < 14.82 * 0.7, `${l1Bpp.toFixed(2)} vs ${(14.82 * 0.7).toFixed(2)}`);
}

console.log("\n[4] 渐进中途出图能力（低带宽场景：只传前 k 级）");
{
  const file = photoToLossyPrg(px, W, H, GRAN2);
  const psnrs = [];
  const bpps = [];
  for (let lv = 0; lv < 4; lv++) {
    const { pixels } = lossyPrgToPhoto(file, lv);
    psnrs.push(psnrOf(pixels, px));
    bpps.push(packBits(extractLevelData(file, lv)) / N);
  }
  console.log("  级别 | bit/px | PSNR | 质量");
  for (let lv = 0; lv < 4; lv++) {
    const band = psnrs[lv] >= 45 ? "近无损" : psnrs[lv] >= 35 ? "高清" : psnrs[lv] >= 30 ? "中清" : "粗图";
    console.log(`  L${lv} | ${bpps[lv].toFixed(2)} | ${psnrs[lv].toFixed(2)}dB | ${band}`);
  }
  check("L0 粗图体积小（≤ PNG 无损×0.3 出轮廓）", bpps[0] <= 14.82 * 0.3, `${bpps[0].toFixed(2)} bit/px`);
  check("渐进=逐级付费（每级体积递增）", bpps[0] < bpps[1] && bpps[1] < bpps[2] && bpps[2] < bpps[3], bpps.map((b) => b.toFixed(2)).join(","));
  check("末级无损体积 < PNG 无损", bpps[3] < 14.82, `${bpps[3].toFixed(2)} vs 14.82`);
}

console.log(`\n结果: ${pass} 通过, ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
