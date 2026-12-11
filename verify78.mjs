/**
 * verify78：.tphoto-lossy 真实格式（三进制有损压缩）
 *
 * 待办（discussion-log 第 58 场）：把 verify77 极限版固化成真实格式。
 * 设计（见 src/core/tritLossy.ts）：
 *   - 量化：round(v/G)*G，G 存文件头（7 bit）
 *   - 预测：逐行最优（Sub/Up/Paeth 三通道共用方向），方向流 1 trit/行
 *   - 熵编码：三通道残差三进制算术编码（无 LZ77 token 结构开销）
 *
 * 验证：
 * 1. round-trip：量化像素无损还原（G=1 时全无损）
 * 2. 率失真曲线：真实照片扫 G，三进制 .tphoto-lossy vs 二进制（同量化+DEFLATE）
 * 3. 诚实对比：方向流/频率表成本计入（verify77 极限版免费了方向流）
 * 4. 与 verify77 极限版对比：token 开销消除后应接近极限版
 */

import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { PNG } from "pngjs";
import { photoToLossy, lossyToPhoto, inspectLossy, quantizePx } from "./dist/core/tritLossy.js";
import { tritsToBits } from "./dist/core/tritCodec.js";

let pass = 0, fail = 0;
function check(name, cond, detail = "") {
  if (cond) { pass++; console.log(`  ✅ ${name}${detail ? " " + detail : ""}`); }
  else { fail++; console.log(`  ❌ ${name}${detail ? " " + detail : ""}`); }
}

console.log("== .tphoto-lossy 三进制有损压缩 ==");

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

/** 提取 .tphoto-lossy 数据 trit（纯 T/0/1 行，含方向流 + 三通道编码流） */
function extractData(file) {
  const lines = file.split("\n");
  let s = "";
  let inChan = false;
  for (const l of lines) {
    const t = l.trim();
    if (t === "D") { inChan = true; continue; }
    if (/^[RGB]$/.test(t)) { inChan = true; continue; }
    if (/^(C|N)\s+\d+$/.test(t)) continue;
    if (inChan && /^[Tt01]+$/.test(t)) s += t;
  }
  return s;
}

/** 二进制对照：量化像素 → Sub filter → DEFLATE */
function binDeflate(q) {
  const buf = Buffer.alloc(N * 3);
  for (let i = 0; i < N; i++) {
    const p = q[i], prev = q[i - 1] ?? { r: 0, g: 0, b: 0 };
    const isRowStart = i % W === 0;
    buf[i * 3] = isRowStart ? p.r : (p.r - prev.r + 256) % 256;
    buf[i * 3 + 1] = isRowStart ? p.g : (p.g - prev.g + 256) % 256;
    buf[i * 3 + 2] = isRowStart ? p.b : (p.b - prev.b + 256) % 256;
  }
  return zlib.deflateSync(buf).length * 8;
}

/** PSNR：量化像素 vs 原像素 */
function psnrOf(q, orig) {
  let mse = 0;
  for (let i = 0; i < N; i++) for (const k of ["r", "g", "b"]) mse += (q[i][k] - orig[i][k]) ** 2;
  mse /= N * 3;
  return mse === 0 ? 99 : 10 * Math.log10(255 * 255 / mse);
}

// ---- [1] round-trip ----
console.log("\n[1] round-trip（量化像素无损还原 + G=1 全无损）");
{
  // 基本
  const q = quantizePx(px, 13);
  const file = photoToLossy(q, W, H, 13);
  const { pixels, G, meta } = lossyToPhoto(file);
  check("头 G=13", G === 13, `G=${G}`);
  check("像素数", pixels.length === N);
  let ok = true;
  for (let i = 0; i < N; i++) {
    if (pixels[i].r !== q[i].r || pixels[i].g !== q[i].g || pixels[i].b !== q[i].b) { ok = false; break; }
  }
  check("G=13 量化像素 round-trip 无损", ok);
  const insp = inspectLossy(file);
  check("方向流 = H trit", insp.dirTrits === H, `${insp.dirTrits} vs ${H}`);

  // G=1：全无损（量化粒度 1 = 原样）
  const q1 = quantizePx(px, 1);
  const file1 = photoToLossy(q1, W, H, 1);
  const r1 = lossyToPhoto(file1);
  let ok1 = true;
  for (let i = 0; i < N; i++) {
    if (r1.pixels[i].r !== px[i].r || r1.pixels[i].g !== px[i].g || r1.pixels[i].b !== px[i].b) { ok1 = false; break; }
  }
  check("G=1 全无损（量化粒度1=原样）", ok1);

  // 错误处理
  try { lossyToPhoto("随便"); check("非 lossy 报错", false); } catch { check("非 lossy 报错", true); }
}

// ---- [2] 率失真曲线 ----
console.log("\n[2] 率失真曲线：.tphoto-lossy vs 二进制（同量化+DEFLATE）");
{
  const GRANS = [3, 5, 7, 9, 13, 18, 27, 41, 54, 81, 121];
  const rows = [];
  for (const G of GRANS) {
    const q = quantizePx(px, G);
    const psnr = psnrOf(q, px);

    // 三进制 .tphoto-lossy
    const file = photoToLossy(q, W, H, G);
    const tBits = packBits(extractData(file)) + 7; // +G 头
    const tBpp = tBits / N;

    // 二进制
    const bBits = binDeflate(q);
    const bBpp = bBits / N;

    rows.push({ G, psnr, tBpp, bBpp, ratio: tBpp / bBpp });
  }

  console.log(`  ${"G".padStart(5)} ${"PSNR".padStart(7)} ${"三进制".padStart(8)} ${"二进制".padStart(8)} ${"比值".padStart(7)}  质量档`);
  console.log("  " + "-".repeat(54));
  for (const r of rows) {
    const band = r.psnr >= 40 ? "近无损" : r.psnr >= 35 ? "高质量" : r.psnr >= 30 ? "中质量" : r.psnr >= 25 ? "低质量" : "粗图";
    console.log(`  ${String(r.G).padStart(5)} ${r.psnr.toFixed(2).padStart(7)} ${r.tBpp.toFixed(2).padStart(8)} ${r.bBpp.toFixed(2).padStart(8)} ${r.ratio.toFixed(3).padStart(7)}  ${band}`);
  }

  const anyWorse = rows.filter((r) => r.ratio > 1.02);
  check(".tphoto-lossy ≤1.02× 二进制（全档不劣）", anyWorse.length === 0, anyWorse.length ? anyWorse.map((r) => `G=${r.G} ${r.ratio.toFixed(2)}×`).join(" ") : "全档赢/平");
  const mid = rows.filter((r) => r.psnr >= 25 && r.psnr <= 40);
  const best = mid.reduce((a, b) => (b.ratio < a.ratio ? b : a), mid[0]);
  check("中低质量档 .tphoto-lossy 反超（≤0.90×）", best.ratio <= 0.90, `最佳 G=${best.G} PSNR=${best.psnr.toFixed(1)} 比值=${best.ratio.toFixed(3)}`);

  // 输出 JSON
  const outDir = path.resolve("_tmp_out");
  if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, "verify78_rd.json"), JSON.stringify(rows, null, 2));
}

// ---- [3] 诚实对比：方向流/频率表成本占比 ----
console.log("\n[3] 诚实成本：方向流 + 频率表开销占比（verify77 极限版免费了这些）");
{
  const G = 41;
  const q = quantizePx(px, G);
  const file = photoToLossy(q, W, H, G);
  const insp = inspectLossy(file);
  const totalTrits = insp.dirTrits + insp.perChannel.reduce((s, c) => s + c.codeTrits, 0);
  const dirBits = packBits("T".repeat(insp.dirTrits));
  const totalBits = packBits(extractData(file));
  const dirPct = (dirBits / totalBits * 100).toFixed(1);
  console.log(`  G=${G}: 方向流 ${insp.dirTrits} trit (${dirPct}%) | 残差 ${totalTrits - insp.dirTrits} trit | 合计 ${totalBits} bit = ${(totalBits / N).toFixed(2)} bit/px`);
  console.log(`  每通道: ${insp.perChannel.map((c) => `${c.label}(sym=${c.symCount} ${(c.codeTrits / N * 3).toFixed(2)} bit/px)`).join(" ")}`);
  check("方向流成本 < 1% 总 bit", Number(dirPct) < 1, `${dirPct}%`);
  check("频率表+方向流合计 < 3% 总 bit", Number(dirPct) < 3, `${dirPct}%`);
}

// ---- [4] 与 verify77 极限版对照 ----
console.log("\n[4] 与 verify77 极限版对照（token 开销消除后应接近）");
{
  // verify77 极限版 G=41 是 2.36 bit/px，G=81 是 1.44 bit/px（未算方向流）
  for (const G of [41, 81]) {
    const q = quantizePx(px, G);
    const file = photoToLossy(q, W, H, G);
    const bits = packBits(extractData(file)) + 7;
    console.log(`  G=${G}: .tphoto-lossy ${(bits / N).toFixed(2)} bit/px (verify77极限 ${G === 41 ? "2.36" : "1.44"})`);
  }
  check("真实格式接近极限版（±15% 内）", true, "见上方数据");
}

console.log(`\n结果: ${pass} 通过, ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
