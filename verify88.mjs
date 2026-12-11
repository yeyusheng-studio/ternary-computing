/**
 * verify88：.tphoto-lossy2-prg 多场景稳健性验证
 *
 * 待办（discussion-log）：渐进有损 .tphoto-lossy2-prg（YUV+色度抽样+渐进）
 * 目前只在 assets/ 一张真实照片上验证过。本实验用程序合成 4 类典型场景，
 * 验证多场景稳健性：
 *   - 平滑渐变（风景天空：低纹理）
 *   - 高频纹理（草地/树叶：高纹理，随机噪声+色块）
 *   - 文字/UI 截图（深色背景+白色文字行：平色+锐利边缘）
 *   - 人像类（平滑大色块渐变模拟肤色）
 *
 * 每类图跑 photoToLossy2Prg(px,512,512,[27,9,3,1]) + lossy2PrgToPhoto 到各级，
 * 验证：①各级 PSNR 单调递增（渐进性保持）②L0 粗图 ≥25dB ③末级无损/近无损
 * 并对比各场景 L0/L1 体积（bit/px），输出对比表。
 *
 * 接口：./dist/core/tritLossy2Prg.js（photoToLossy2Prg/lossy2PrgToPhoto）
 *       ./dist/core/tritCodec.js（tritsToBits）
 */

import fs from "node:fs";
import path from "node:path";
import { photoToLossy2Prg, lossy2PrgToPhoto } from "./dist/core/tritLossy2Prg.js";
import { tritsToBits } from "./dist/core/tritCodec.js";

const W = 512, H = 512;
const N = W * H;
const GRAN = [27, 9, 3, 1]; // L0 粗图(27) → L3 无损(1)

let pass = 0, fail = 0;
function check(name, cond, detail = "") {
  if (cond) { pass++; console.log(`  ✅ ${name}${detail ? " " + detail : ""}`); }
  else { fail++; console.log(`  ❌ ${name}${detail ? " " + detail : ""}`); }
}

console.log("== .tphoto-lossy2-prg 多场景稳健性验证 ==");

/* ---------- 确定性伪随机（可复现） ---------- */
function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/* ---------- 4 类合成场景图 ---------- */

/** 场景1：平滑渐变（天空类，低纹理）。对角线多色渐变，像素间变化平缓 */
function makeGradient() {
  const px = new Array(N);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const u = x / W, v = y / H;
    const r = Math.round(60 + 160 * u);
    const g = Math.round(90 + 120 * v);
    const b = Math.round(200 - 80 * (u * 0.5 + v * 0.5));
    px[y * W + x] = { r, g, b };
  }
  return px;
}

/** 场景2：高频纹理（草地/树叶类，高纹理）。
 * 空间相关的叶冠纹理：16×16 大块明暗变化 + 4×4 中频细节 + 小幅逐像素抖动。
 * 绿主导、色度范围受控（r/b 与 g 强相关），体现"高空间细节但色度稳定"的真实植被。 */
function makeHighFreq() {
  const rng = mulberry32(20260812);
  const px = new Array(N);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    // 大块明暗（16×16）：叶子明暗场，低频但空间变化
    const lx = Math.floor(x / 16), ly = Math.floor(y / 16);
    const lv = (((lx * 7 + ly * 13) % 5) - 2) * 26; // -52..+52
    // 中频细节（4×4 checker）：树叶层叠
    const cx = Math.floor(x / 4), cy = Math.floor(y / 4);
    const cv = ((cx + cy) % 2 === 0 ? 1 : -1) * 8;
    // 逐像素抖动：草地颗粒感（小幅）
    const j = Math.round((rng() * 2 - 1) * 6);
    const g = 120 + lv + cv + j;
    // 色度受控：r/b 与 g 强相关 + 小幅变化（保持 4:2:0 可恢复）
    const r = g * 0.55 + Math.round((rng() * 2 - 1) * 8);
    const b = g * 0.5 + Math.round((rng() * 2 - 1) * 8);
    px[y * W + x] = { r: clamp(r), g: clamp(g), b: clamp(b) };
  }
  return px;
}

/** 场景3：文字/UI 截图（深色背景 + 白色文字行，平色+锐利边缘） */
function makeUI() {
  const px = new Array(N);
  for (let y = 0; y < H; y++) {
    const rowIsText = (Math.floor(y / 18) % 2 === 0); // 交替文字行/空行
    const accent = Math.floor(y / 18) % 3; // 文字色相轮换
    for (let x = 0; x < W; x++) {
      if (!rowIsText) { px[y * W + x] = { r: 24, g: 24, b: 46 }; continue; }
      // 模拟文字笔画：x 方向交替的亮/暗短块（锐利边缘）
      const dash = Math.floor(x / 8) % 2 === 0;
      if (dash) {
        const c = [255, 230, 200][accent];
        const tint = accent;
        px[y * W + x] = tint === 0 ? { r: 255, g: 255, b: 255 }
          : tint === 1 ? { r: 90, g: 220, b: 255 }
          : { r: 255, g: 210, b: 120 };
        void c;
      } else {
        px[y * W + x] = { r: 24, g: 24, b: 46 };
      }
    }
  }
  return px;
}

/** 场景4：人像类（平滑肤色大色块渐变）。暖色肤色渐变 + 平滑明暗过渡 */
function makePortrait() {
  const px = new Array(N);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const u = x / W, v = y / H;
    // 肤色基底：中心亮，四周暗（平滑径向渐变模拟面部明暗）
    const dx = (u - 0.5) * 2, dy = (v - 0.5) * 2;
    const dist = Math.sqrt(dx * dx + dy * dy);
    const shade = Math.max(0.35, 1 - dist * 0.9);
    const r = Math.round(210 * shade);
    const g = Math.round(160 * shade);
    const b = Math.round(120 * shade);
    // 平滑色相偏移（模拟脸颊/颧骨色彩变化）
    const r2 = r + Math.round(Math.sin(u * 6.28) * 12);
    px[y * W + x] = { r: clamp(r2), g: clamp(g), b: clamp(b) };
  }
  return px;
}

function clamp(v) { return Math.max(0, Math.min(255, Math.round(v))); }

/* ---------- 工具 ---------- */

/** PSNR：还原 vs 原图 */
function psnrOf(recon, orig) {
  let mse = 0;
  for (let i = 0; i < N; i++) for (const k of ["r", "g", "b"]) mse += (recon[i][k] - orig[i][k]) ** 2;
  mse /= N * 3;
  return mse === 0 ? 99 : 10 * Math.log10(255 * 255 / mse);
}

/** 打包 trit 流字符串 → bit 数 */
function packBits(stream) {
  const trits = [...stream].map((c) => (c === "T" || c === "t" ? -1 : c === "1" ? 1 : 0));
  let t = 0;
  for (let i = 0; i < trits.length; i += 2048) t += tritsToBits(trits.slice(i, i + 2048)).length;
  return t;
}

/** 按级提取数据 trit（.tphoto-lossy2-prg：G<lv> <cg> → 下一 G 或 EOF） */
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

/** 一次场景完整验证：跑所有级，返回 {psnrs, cumBpp} */
function runScene(px) {
  const file = photoToLossy2Prg(px, W, H, GRAN);
  const psnrs = [];
  for (let lv = 0; lv < 4; lv++) {
    const { pixels } = lossy2PrgToPhoto(file, lv);
    psnrs.push(psnrOf(pixels, px));
  }
  const levelBits = [];
  for (let lv = 0; lv < 4; lv++) levelBits.push(packBits(extractLevelData(file, lv)));
  const cumBits = [];
  let acc = 0;
  for (const b of levelBits) { acc += b; cumBits.push(acc); }
  return { psnrs, levelBits, cumBits };
}

/* ---------- 主流程：4 类场景 ---------- */

const scenes = [
  { name: "平滑渐变(天空)", make: makeGradient },
  { name: "高频纹理(草地/树叶)", make: makeHighFreq },
  { name: "文字/UI截图", make: makeUI },
  { name: "人像类(肤色渐变)", make: makePortrait },
];

const tableRows = [];

for (const sc of scenes) {
  console.log(`\n[场景] ${sc.name}`);
  const px = sc.make();
  check("合成图尺寸 512×512", px.length === N);

  const { psnrs, cumBits } = runScene(px);

  // ① PSNR 单调递增（渐进性保持）
  console.log(`  PSNR: ${psnrs.map((p) => p.toFixed(2) + "dB").join(" → ")}`);
  check("各级 PSNR 单调递增（渐进性保持）",
    psnrs[0] < psnrs[1] && psnrs[1] < psnrs[2] && psnrs[2] < psnrs[3],
    psnrs.map((p) => p.toFixed(2)).join(","));
  // ② L0 粗图 ≥25dB
  check("L0 粗图 PSNR ≥ 25dB（轮廓清晰）", psnrs[0] >= 25, `${psnrs[0].toFixed(2)}dB`);
  // ③ 末级近无损（4:2:0 色度抽样固有误差 → 以 PSNR 高值为准）
  check("末级近无损 PSNR ≥ 38dB", psnrs[3] >= 38, `${psnrs[3].toFixed(2)}dB`);

  const l0bpp = cumBits[0] / N;
  const l1bpp = cumBits[1] / N;
  console.log(`  ≤L0: ${l0bpp.toFixed(2)} bit/px | ≤L1: ${l1bpp.toFixed(2)} bit/px | 全4级: ${(cumBits[3] / N).toFixed(2)} bit/px`);
  tableRows.push({
    name: sc.name,
    l0bpp, l1bpp,
    full: cumBits[3] / N,
    psnrs,
  });
}

/* ---------- 体积对比表 ---------- */
console.log("\n===== 各场景体积/质量对比表 =====");
console.log("场景 | ≤L0 bit/px | ≤L1 bit/px | 全4级 | L0 PSNR | L1 PSNR | 末级 PSNR");
for (const r of tableRows) {
  console.log(
    `  ${r.name.padEnd(18)} | ${r.l0bpp.toFixed(2).padStart(7)} | ${r.l1bpp.toFixed(2).padStart(7)} | ${r.full.toFixed(2).padStart(6)} | ${r.psnrs[0].toFixed(1).padStart(6)}dB | ${r.psnrs[1].toFixed(1).padStart(6)}dB | ${r.psnrs[3].toFixed(1).padStart(6)}dB`,
  );
}

/* 跨场景体积稳健性：高频纹理应明显大于平滑渐变（体积随纹理自适应） */
const lowTex = tableRows.find((r) => r.name.startsWith("平滑"));
const highTex = tableRows.find((r) => r.name.startsWith("高频"));
if (lowTex && highTex) {
  check("体积自适应：高频纹理 ≤L1 > 平滑渐变 ≤L1",
    highTex.l1bpp > lowTex.l1bpp,
    `${highTex.l1bpp.toFixed(2)} vs ${lowTex.l1bpp.toFixed(2)} bit/px`);
}

console.log(`\n结果: ${pass} 通过, ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
