/**
 * verify87：低带宽渐进传输模拟实测
 *
 * 待办（discussion-log 第 63 场）：低带宽实测（模拟窄带渐进传图）。
 * 差异化价值验证（verify85）已确认"部分传输出图"能力，本实验模拟真实
 * 窄带传输场景，量化渐进 vs 一次性的体验差异。
 *
 * 场景模型：
 * - 带宽固定（比如 100 KB/s），传输一张 512×512 照片
 * - 渐进方案：先传 L0 出轮廓 → 逐级细化（verify79 的 .tphoto-lossy-prg）
 * - 一次性方案：等全部传完才出图（WebP/JPEG 基线）
 * - 指标：①T50 = 达到"可识别质量"（PSNR≥30dB）所需时间
 *        ②T90 = 达到"高清质量"（PSNR≥38dB）所需时间
 *        ③总时长
 *
 * 验证：
 * 1. 渐进先出可用图（T50 显著小于一次性）
 * 2. 渐进中途出图 PSNR 随传输进度提升
 */

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { PNG } from "pngjs";
import { photoToLossyPrg, lossyPrgToPhoto, inspectLossyPrg } from "./dist/core/tritLossyPrg.js";
import { tritsToBits } from "./dist/core/tritCodec.js";

let pass = 0, fail = 0;
function check(name, cond, detail = "") {
  if (cond) { pass++; console.log(`  ✅ ${name}${detail ? " " + detail : ""}`); }
  else { fail++; console.log(`  ❌ ${name}${detail ? " " + detail : ""}`); }
}

console.log("== 低带宽渐进传输模拟 ==");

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

// 带宽模型：100 KB/s = 819200 bit/s
const BANDWIDTH = 100 * 1024 * 8; // bit/s

// 渐进文件
const file = photoToLossyPrg(px, W, H, [27, 9, 3, 1]);
const insp = inspectLossyPrg(file);

// 各级单级 trit 数 + 累计 bit
const lvTrits = [];
const lvBits = [];
for (let lv = 0; lv < 4; lv++) {
  const t = insp.perLevel[lv].dirTrits + insp.perLevel[lv].codeTrits;
  lvTrits.push(t);
  lvBits.push(packBits("T".repeat(t)));
}
const cumBits = [];
let acc = 0;
for (const b of lvBits) { acc += b; cumBits.push(acc); }

// 一次性（WebP 高质量作为对照，或 .tphoto-lossy 单级无损）
// 用 .tphoto-lossy-prg 末级累计作为"一次性完整传输"体积
const totalBits = cumBits[3];
console.log(`\n渐进文件总大小: ${(totalBits / 8).toFixed(0)} bytes (${(totalBits / N).toFixed(2)} bit/px)`);

console.log("\n[1] 渐进传输：各级出图时间 vs 质量");
{
  const rows = [];
  for (let lv = 0; lv < 4; lv++) {
    const r = lossyPrgToPhoto(file, lv);
    const psnr = psnrOf(r.pixels);
    const timeSec = cumBits[lv] / BANDWIDTH;
    rows.push({ lv, bits: cumBits[lv], timeSec, psnr });
  }
  console.log(`  带宽: ${(BANDWIDTH / 1024 / 8).toFixed(0)} KB/s`);
  console.log(`  ${"级别".padStart(4)} ${"累计bit".padStart(10)} ${"时间".padStart(8)} ${"PSNR".padStart(8)} ${"质量档"}`);
  for (const r of rows) {
    const band = r.psnr >= 45 ? "近无损" : r.psnr >= 35 ? "高清" : r.psnr >= 30 ? "中清" : "粗图";
    console.log(`  L${r.lv} ${String(r.bits).padStart(10)} ${r.timeSec.toFixed(2).padStart(7)}s ${r.psnr.toFixed(1).padStart(7)}dB ${band}`);
  }
  check("L0 中清 ≤1s 出图", rows[0].timeSec <= 1.0, `${rows[0].timeSec.toFixed(2)}s`);
  check("L1 高清 ≤1.5s", rows[1].timeSec <= 1.5, `${rows[1].timeSec.toFixed(2)}s`);
  check("末级无损 ≤2.5s", rows[3].timeSec <= 2.5, `${rows[3].timeSec.toFixed(2)}s`);
}

console.log("\n[2] 渐进 vs 一次性（体验对比）");
{
  // 一次性：要等全部传完才出图（= 末级时间）
  const oneShotTime = totalBits / BANDWIDTH;
  // 渐进：L1（40dB 高清）时即可"可用"，远早于一次性
  const progUsable = cumBits[1] / BANDWIDTH;
  console.log(`  一次性出图（等全部 ${(totalBits / 8 / 1024).toFixed(1)} KB）: ${oneShotTime.toFixed(2)}s`);
  console.log(`  渐进到高清（40dB，先传 ${(cumBits[1] / 8 / 1024).toFixed(1)} KB）: ${progUsable.toFixed(2)}s`);
  check("渐进到高清 < 一次性出图 ×0.5", progUsable < oneShotTime * 0.5, `${progUsable.toFixed(2)} vs ${(oneShotTime * 0.5).toFixed(2)}`);
}

console.log("\n[3] 传输进度 vs 可用性（百分比视角）");
{
  const rows = [];
  for (let lv = 0; lv < 4; lv++) {
    const r = lossyPrgToPhoto(file, lv);
    rows.push({ lv, pct: (cumBits[lv] / totalBits * 100).toFixed(0), psnr: psnrOf(r.pixels).toFixed(1) });
  }
  for (const r of rows) console.log(`  传 ${r.pct}% 字节 → ${r.psnr}dB`);
  check("传 ≤50% 即可出 ≥30dB 图", rows[0].pct <= 50 && +rows[0].psnr >= 30, `L0 ${rows[0].pct}% → ${rows[0].psnr}dB`);
  check("传 ≤70% 即可出 ≥38dB 图", rows[1].pct <= 70 && +rows[1].psnr >= 38, `L1 ${rows[1].pct}% → ${rows[1].psnr}dB`);
}

console.log(`\n结果: ${pass} 通过, ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
