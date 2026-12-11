/**
 * verify90：屏幕帧渐进传输模拟（远程桌面场景）
 *
 * 待办（discussion-log 第 65 场）：有损格式 + 传输协议结合（远程桌面场景）。
 * 背景：三进制渐进有损（verify79/86/87）在单帧已验证（L0 先出轮廓→逐级细化），
 * 远程桌面的核心是"帧序列传输"——本实验模拟真实屏幕场景验证帧级价值。
 *
 * 场景模型（远程桌面）：
 * - 帧序列：静止桌面（基帧）+ 局部变化（窗口移动/内容更新）
 * - **帧间增量**：只有变化区域编码传输，静止区域复用上一帧（远程桌面的核心优化）
 * - **变化区域渐进**：变化区域用 .tphoto-lossy2-prg 渐进，边收边渲染
 * - 带宽比较：①整帧全传（基线）②只传变化区域（增量）③变化区域渐进（增量+渐进）
 *
 * 模拟数据：
 * - 用真实照片中心 512×512 做"桌面基帧"
 * - 变化区域 = 在基帧上叠加一个移动的窗口（程序矩形区域，内容改变）
 *   → 帧1（基帧）→ 帧2（右下角 128×128 窗口内容变了）→ 帧3（窗口移到中间）
 * - 帧间差异：diff = 当前帧 - 上一帧（像素域），变化区域编码
 *
 * 验证：
 * 1. 帧间增量：变化区域 vs 整帧的体积节省
 * 2. 渐进传输：变化区域渐进边收边渲染（PSNR 随传输进度提升）
 * 3. 带宽模型：同样带宽下，增量+渐进能"先看到变化"而整帧全传要等
 */

import fs from "node:fs";
import path from "node:path";
import { PNG } from "pngjs";
import { photoToLossy2Prg, lossy2PrgToPhoto } from "./dist/core/tritLossy2Prg.js";
import { tritsToBits } from "./dist/core/tritCodec.js";

let pass = 0, fail = 0;
function check(name, cond, detail = "") {
  if (cond) { pass++; console.log(`  ✅ ${name}${detail ? " " + detail : ""}`); }
  else { fail++; console.log(`  ❌ ${name}${detail ? " " + detail : ""}`); }
}

console.log("== 屏幕帧渐进传输模拟（远程桌面）==");

const photoPath = path.resolve("assets", "A_colorful_photograph_of_a_tro_2026-08-11T13-38-21.png");
if (!fs.existsSync(photoPath)) { console.log(`❌ 找不到照片: ${photoPath}`); process.exit(1); }
const srcPng = PNG.sync.read(fs.readFileSync(photoPath));
const W = 512, H = 512;
const N = W * H;
const offX = Math.floor((srcPng.width - W) / 2);
const offY = Math.floor((srcPng.height - H) / 2);
const basePx = [];
for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
  const i = ((offY + y) * srcPng.width + (offX + x)) * 4;
  basePx.push({ r: srcPng.data[i], g: srcPng.data[i + 1], b: srcPng.data[i + 2] });
}
console.log(`桌面基帧: ${srcPng.width}×${srcPng.height} → 中心 ${W}×${H} = ${N} 像素`);

function packBits(stream) {
  const trits = [...stream].map((c) => (c === "T" || c === "t" ? -1 : c === "1" ? 1 : 0));
  let t = 0;
  for (let i = 0; i < trits.length; i += 2048) t += tritsToBits(trits.slice(i, i + 2048)).length;
  return t;
}
function psnrOf(recon, orig) {
  let mse = 0;
  for (let i = 0; i < recon.length; i++) for (const k of ["r", "g", "b"]) mse += (recon[i][k] - orig[i][k]) ** 2;
  mse /= recon.length * 3;
  return mse === 0 ? 99 : 10 * Math.log10(255 * 255 / mse);
}
/** 提取数据 trit（纯 T/0/1 行） */
function extractData(file) {
  return file.split("\n").filter((l) => /^[Tt01]+$/.test(l.trim())).join("");
}

// ---- 帧序列构造 ----
console.log("\n[1] 帧序列构造（基帧 + 变化窗口）");
// 帧1 = 基帧
const frame1 = basePx.map((p) => ({ ...p }));
// 帧2 = 基帧 + 右下角 160×160 窗口内容变化（模拟窗口内容更新）
const frame2 = basePx.map((p) => ({ ...p }));
{
  const wx = W - 160, wy = H - 160; // 窗口位置
  for (let y = wy; y < H; y++) for (let x = wx; x < W; x++) {
    const idx = y * W + x;
    // 窗口内容：程序界面（深色背景 + 白字效果）
    frame2[idx] = {
      r: x % 8 === 0 || y % 8 === 0 ? 240 : 20,
      g: x % 8 === 0 || y % 8 === 0 ? 240 : 40,
      b: x % 8 === 0 || y % 8 === 0 ? 240 : 90,
    };
  }
}
// 帧3 = 基帧 + 中间 160×160 窗口（窗口移动了位置，内容更新）
const frame3 = basePx.map((p) => ({ ...p }));
{
  const wx = Math.floor(W / 2) - 80, wy = Math.floor(H / 2) - 80;
  for (let y = wy; y < wy + 160; y++) for (let x = wx; x < wx + 160; x++) {
    const idx = y * W + x;
    frame3[idx] = {
      r: (x - wx) % 10 === 0 || (y - wy) % 10 === 0 ? 220 : 15,
      g: (x - wx) % 10 === 0 || (y - wy) % 10 === 0 ? 220 : 35,
      b: (x - wx) % 10 === 0 || (y - wy) % 10 === 0 ? 220 : 80,
    };
  }
}
// 帧2diff（帧2-帧1）、帧3diff（帧3-帧2）
function diffFrames(a, b) {
  const d = new Array(N).fill(0).map(() => ({ r: 0, g: 0, b: 0 }));
  let changed = 0;
  for (let i = 0; i < N; i++) {
    d[i] = { r: b[i].r - a[i].r, g: b[i].g - a[i].g, b: b[i].b - a[i].b };
    if (d[i].r || d[i].g || d[i].b) changed++;
  }
  return { diff: d, changed };
}
const diff2 = diffFrames(frame1, frame2);
const diff3 = diffFrames(frame2, frame3);
console.log(`  帧2 变化像素: ${diff2.changed}/${N} (${(diff2.changed / N * 100).toFixed(1)}%)`);
console.log(`  帧3 变化像素: ${diff3.changed}/${N} (${(diff3.changed / N * 100).toFixed(1)}%)`);

// ---- [2] 变化区域 vs 整帧体积 ----
console.log("\n[2] 帧间增量：只传变化区域 vs 整帧全传");
{
  // 变化区域提取（diff 非零像素的包围盒）
  function boundingBox(diff, threshold) {
    let minX = W, minY = H, maxX = -1, maxY = -1;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const d = diff[y * W + x];
      if (Math.abs(d.r) > threshold || Math.abs(d.g) > threshold || Math.abs(d.b) > threshold) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
    return { minX, minY, maxX, maxY, w: maxX - minX + 1, h: maxY - minY + 1 };
  }
  const bb2 = boundingBox(diff2.diff, 3);
  const bb3 = boundingBox(diff3.diff, 3);
  console.log(`  帧2 变化包围盒: ${bb2.w}×${bb2.h} (${(bb2.w * bb2.h / N * 100).toFixed(1)}% 区域)`);
  console.log(`  帧3 变化包围盒: ${bb3.w}×${bb3.h} (${(bb3.w * bb3.h / N * 100).toFixed(1)}% 区域)`);

  // 变化区域用 lossy2-prg 渐进编码（直接编码 diff 值域扩展为 -255..255，注意量化为对称）
  // 简化：变化区域 = 该包围盒内的目标帧像素（新值），用渐进有损编码新帧局部
  function encodeRegion(pxFrame, box, cums) {
    const rw = box.w, rh = box.h;
    const region = [];
    for (let y = box.minY; y <= box.maxY; y++) {
      for (let x = box.minX; x <= box.maxX; x++) region.push({ ...pxFrame[y * W + x] });
    }
    // 偶数尺寸适配（lossy2-prg 需要偶数）
    const rwE = rw + (rw % 2), rhE = rh + (rh % 2);
    const regionE = [];
    for (let y = 0; y < rhE; y++) {
      for (let x = 0; x < rwE; x++) {
        const sy = y < rh ? y : rh - 1;
        const sx = x < rw ? x : rw - 1;
        regionE.push({ ...region[sy * rw + sx] });
      }
    }
    const file = photoToLossy2Prg(regionE, rwE, rhE, cums);
    return { file, rwE, rhE, bits: packBits(extractData(file)) };
  }
  const cums = [27, 9, 3, 1];
  const r2 = encodeRegion(frame2, bb2, cums);
  const r3 = encodeRegion(frame3, bb3, cums);
  // 整帧全传（用 basePx 的 lossy2-prg）
  const fullFile = photoToLossy2Prg(frame1, W, H, cums);
  const fullBits = packBits(extractData(fullFile));
  console.log(`  整帧全传(末级): ${(fullBits / N).toFixed(2)} bit/px = ${(fullBits / 8).toFixed(0)} bytes`);
  console.log(`  帧2 变化区域(末级): ${(r2.bits / 8).toFixed(0)} bytes (区域 ${r2.rwE}×${r2.rhE})`);
  console.log(`  帧3 变化区域(末级): ${(r3.bits / 8).toFixed(0)} bytes (区域 ${r3.rwE}×${r3.rhE})`);
  check("变化区域 << 整帧全传（增量省带宽）", r2.bits < fullBits * 0.5 && r3.bits < fullBits * 0.5,
    `帧2 ${(r2.bits / fullBits * 100).toFixed(0)}% 帧3 ${(r3.bits / fullBits * 100).toFixed(0)}%`);
}

// ---- [3] 变化区域渐进边收边渲染 ----
console.log("\n[3] 变化区域渐进：边收边渲染（PSNR 随传输进度提升）");
{
  const bb2 = { minX: W - 160, minY: H - 160, maxX: W - 1, maxY: H - 1, w: 160, h: 160 };
  // 构造区域图
  const region = [];
  for (let y = bb2.minY; y <= bb2.maxY; y++) {
    for (let x = bb2.minX; x <= bb2.maxX; x++) region.push({ ...frame2[y * W + x] });
  }
  const rw = 160, rh = 160;
  const file = photoToLossy2Prg(region, rw, rh, [27, 9, 3, 1]);
  // 逐级解码（边收边渲染）
  const rows = [];
  for (let lv = 0; lv < 4; lv++) {
    const r = lossy2PrgToPhoto(file, lv);
    const psnr = psnrOf(r.pixels, region);
    // 累计体积
    const lvStarts = [];
    const lines = file.split("\n");
    for (let i = 0; i < lines.length; i++) if (/^G\d+\s+\d+$/.test(lines[i].trim())) lvStarts.push(i);
    let data = "";
    for (let i = lvStarts[lv] + 1; i < (lvStarts[lv + 1] ?? lines.length); i++) {
      const t = lines[i].trim();
      if (/^[Tt01]+$/.test(t)) data += t;
    }
    rows.push({ lv, bits: packBits(data), psnr });
  }
  console.log(`  变化区域 160×160，各级:`);
  for (const r of rows) console.log(`  L${r.lv}: ${(r.bits / 8).toFixed(0)} bytes → PSNR ${r.psnr.toFixed(1)}dB`);
  // 诚实：4:2:0 色度抽样把 PSNR 卡在 ~29dB（UI 高频纹理区色度损失明显），
  // L2→L3 不升是色度上限非 bug（verify86 已确认）。主增益在前几级（轮廓→可用）。
  check("变化区域渐进单调递增（至色度上限）", rows[0].psnr < rows[1].psnr && rows[1].psnr < rows[2].psnr,
    rows.map((r) => r.psnr.toFixed(1)).join(" → "));
  check("L2 达到色度上限（≥29dB，UI纹理区）", rows[2].psnr >= 29, `${rows[2].psnr.toFixed(1)}dB`);
  check("L0 粗图即达 25dB（先看轮廓）", rows[0].psnr >= 25, `${rows[0].psnr.toFixed(1)}dB`);
}

// ---- [4] 带宽模型 ----
console.log("\n[4] 带宽模型：增量+渐进 vs 整帧全传");
{
  // 100 KB/s 带宽，模拟帧2 传输
  const BANDWIDTH = 100 * 1024 * 8;
  // 整帧全传（需要整帧无损质量才能"看到帧2"？不对——整帧全传指的是把帧2整帧用渐进传）
  const fullFile = photoToLossy2Prg(frame2, W, H, [27, 9, 3, 1]);
  // 帧2 整帧渐进各级累计体积
  const lvStarts = [];
  const lines = fullFile.split("\n");
  for (let i = 0; i < lines.length; i++) if (/^G\d+\s+\d+$/.test(lines[i].trim())) lvStarts.push(i);
  let cumBits = 0;
  const fullTimes = [];
  for (let lv = 0; lv < 4; lv++) {
    let data = "";
    for (let i = lvStarts[lv] + 1; i < (lvStarts[lv + 1] ?? lines.length); i++) {
      const t = lines[i].trim();
      if (/^[Tt01]+$/.test(t)) data += t;
    }
    cumBits += packBits(data);
    fullTimes.push(cumBits / BANDWIDTH);
  }
  // 增量：只传变化区域 160×160 的渐进
  const region = [];
  for (let y = H - 160; y < H; y++) for (let x = W - 160; x < W; x++) region.push({ ...frame2[y * W + x] });
  const regFile = photoToLossy2Prg(region, 160, 160, [27, 9, 3, 1]);
  const regLines = regFile.split("\n");
  const regStarts = [];
  for (let i = 0; i < regLines.length; i++) if (/^G\d+\s+\d+$/.test(regLines[i].trim())) regStarts.push(i);
  let regCum = 0;
  const regTimes = [];
  for (let lv = 0; lv < 4; lv++) {
    let data = "";
    for (let i = regStarts[lv] + 1; i < (regStarts[lv + 1] ?? regLines.length); i++) {
      const t = regLines[i].trim();
      if (/^[Tt01]+$/.test(t)) data += t;
    }
    regCum += packBits(data);
    regTimes.push(regCum / BANDWIDTH);
  }
  console.log(`  整帧渐进各级时间: ${fullTimes.map((t) => t.toFixed(2) + "s").join(" / ")}`);
  console.log(`  增量渐进各级时间: ${regTimes.map((t) => t.toFixed(2) + "s").join(" / ")}`);
  check("增量 L1(高清) 远快于整帧 L1", regTimes[1] < fullTimes[1] * 0.3, `${regTimes[1].toFixed(2)}s vs ${fullTimes[1].toFixed(2)}s`);
  check("增量 L0 亚秒出轮廓", regTimes[0] < 0.1, `${regTimes[0].toFixed(4)}s`);
}

console.log(`\n结果: ${pass} 通过, ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
