/**
 * verify77：三进制有损压缩率失真曲线（真实照片扫量化粒度）
 *
 * 待办（discussion-log 第 57 场之后）：有损赛道（WebP/JPEG 的领域）。
 * 背景（第 57 场方法论）：PNG 是无损赛道，有信息论下界卡死（真实照片 ~14.7
 * bit/px），三进制已打平 0.99×——无损到头了。收益大的方向是有损压缩：
 * 没有下界卡着，压缩率上限取决于"允许失真多少"（率失真理论）。
 *
 * 三进制有损管线（复用 verify71 的对称量化原理）：
 *   pixels → round(v/G)*G 对称量化 → 差分(Sub) → 通道分离 LZ77 →
 *   token 三叉 Huffman（LZH 管线）→ 打包成 bit
 * 二进制对照（公平：同样的量化策略，只隔离进制/编码）：
 *   同量化 → Sub filter → DEFLATE（PNG 基线同款）
 *
 * 验证：
 * 1. round-trip：量化→压缩→解压 还原量化像素（有损是"量化有损"不是"管线有损"）
 * 2. 率失真表：量化粒度 G → PSNR → 三进制 bit/px → 二进制 bit/px → 比值
 * 3. 结论：三进制有损在哪些质量区间有原生优势（量级分层 + 无块效应）
 */

import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { PNG } from "pngjs";
import { photoToLzHuff, lzHuffToPhoto } from "./dist/core/tritLZHuff.js";
import { buildModel, arithEncode } from "./dist/core/tritArith.js";
import { tritsToBits } from "./dist/core/tritCodec.js";

/** Paeth 预测器（verify74 同款） */
function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

let pass = 0, fail = 0;
function check(name, cond, detail = "") {
  if (cond) { pass++; console.log(`  ✅ ${name}${detail ? " " + detail : ""}`); }
  else { fail++; console.log(`  ❌ ${name}${detail ? " " + detail : ""}`); }
}

console.log("== 三进制有损压缩：率失真曲线（真实照片）==");

// 加载真实照片（同 verify74：1024×1024 取中心 512×512）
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

/** 对称量化：round(v/G)*G（verify71 原理） */
function quantize(pxArr, G) {
  return pxArr.map((p) => ({ r: Math.round(p.r / G) * G, g: Math.round(p.g / G) * G, b: Math.round(p.b / G) * G }));
}

/**
 * 三进制有损编码（LZH 管线版）：量化像素直接走 LZH
 * 注：归一化(÷G)对 Huffman 无效（熵编码只关心频率不关心值大小），故直接用量化值。
 */
function ternaryLossyLzh(pxArr, W, H, N, G) {
  const q = quantize(pxArr, G);
  const file = photoToLzHuff(q, W, H);
  const bits = packBits(extractData(file));
  const headerBits = 7; // G 值存头
  return bits + headerBits;
}

/**
 * 三进制有损编码（极限版）：量化 → 逐行最优预测 → 三进制算术编码
 * 这是 verify74 证明达到信息论下界的方法（无 token 结构开销）。
 * 对比目的是区分"进制本身" vs "LZH 管线 token 开销"。
 */
function ternaryLossyLimit(pxArr, W, H, N, G) {
  const q = quantize(pxArr, G);
  // 逐行最优预测（Sub/Up/Paeth 每行选，L1 成本）
  const chans = { r: [], g: [], b: [] };
  for (let y = 0; y < H; y++) {
    const rowCosts = { sub: 0, up: 0, paeth: 0 };
    const rowRes = { sub: [], up: [], paeth: [] };
    for (let x = 0; x < W; x++) {
      const idx = y * W + x;
      const p = q[idx];
      const a = x > 0 ? q[idx - 1] : null;
      const b = y > 0 ? q[idx - W] : null;
      const c = x > 0 && y > 0 ? q[idx - W - 1] : null;
      for (const k of ["r", "g", "b"]) {
        const av = a ? a[k] : 0, bv = b ? b[k] : 0, cv = c ? c[k] : 0;
        rowRes.sub.push(p[k] - av); rowRes.up.push(p[k] - bv); rowRes.paeth.push(p[k] - paeth(av, bv, cv));
        rowCosts.sub += Math.abs(p[k] - av); rowCosts.up += Math.abs(p[k] - bv); rowCosts.paeth += Math.abs(p[k] - paeth(av, bv, cv));
      }
    }
    const best = rowCosts.sub <= rowCosts.up && rowCosts.sub <= rowCosts.paeth ? "sub"
      : rowCosts.up <= rowCosts.paeth ? "up" : "paeth";
    const arr = rowRes[best];
    for (let x = 0; x < W; x++) {
      chans.r.push(arr[x * 3]); chans.g.push(arr[x * 3 + 1]); chans.b.push(arr[x * 3 + 2]);
    }
  }
  let bits = 0;
  for (const arr of Object.values(chans)) {
    const freqs = new Map();
    for (const v of arr) freqs.set(v, (freqs.get(v) ?? 0) + 1);
    const model = buildModel(freqs);
    const code = arithEncode(arr, model);
    bits += tritsToBits([...code].map((c) => (c === "T" ? -1 : c === "1" ? 1 : 0))).length;
  }
  const headerBits = 7;
  return bits + headerBits;
}

/** 打包 trit 流 → bit 数 */
function packBits(stream) {
  const trits = [...stream].map((c) => (c === "T" || c === "t" ? -1 : c === "1" ? 1 : 0));
  let t = 0;
  for (let i = 0; i < trits.length; i += 2048) t += tritsToBits(trits.slice(i, i + 2048)).length;
  return t;
}

/** 提取 LZH 数据流（纯 T/0/1 行，跳过 R/G/B 与 T/V/D/L 头和码表行） */
function extractData(file) {
  const lines = file.split("\n");
  const segs = [[], [], []];
  let cur = -1;
  for (const l of lines) {
    const t = l.trim();
    const idx = t === "R" ? 0 : t === "G" ? 1 : t === "B" ? 2 : -1;
    if (idx >= 0) { cur = idx; continue; }
    if (cur >= 0 && /^[Tt01]+$/.test(t)) segs[cur].push(t);
  }
  return segs.map((s) => s.join("")).join("");
}

/** 二进制对照：量化像素 → Sub filter → DEFLATE */
function binDeflate(pxArr, W, N) {
  const buf = Buffer.alloc(N * 3);
  for (let i = 0; i < N; i++) {
    const p = pxArr[i], prev = pxArr[i - 1] ?? { r: 0, g: 0, b: 0 };
    const isRowStart = i % W === 0;
    buf[i * 3] = isRowStart ? p.r : (p.r - prev.r + 256) % 256;
    buf[i * 3 + 1] = isRowStart ? p.g : (p.g - prev.g + 256) % 256;
    buf[i * 3 + 2] = isRowStart ? p.b : (p.b - prev.b + 256) % 256;
  }
  return zlib.deflateSync(buf).length * 8;
}

/** PSNR：量化像素 vs 原像素 */
function psnrOf(q, orig, N) {
  let mse = 0;
  for (let i = 0; i < N; i++) for (const k of ["r", "g", "b"]) mse += (q[i][k] - orig[i][k]) ** 2;
  mse /= N * 3;
  return mse === 0 ? 99 : 10 * Math.log10(255 * 255 / mse);
}

// ---- [1] 有损管线 round-trip：量化像素经 LZH 无损还原 ----
console.log("\n[1] 有损管线 round-trip（量化→压缩→解压 = 量化像素，管线本身无损）");
{
  const G = 13;
  const q = quantize(px, G);
  const file = photoToLzHuff(q, W, H);
  const { pixels } = lzHuffToPhoto(file);
  let ok = true;
  for (let i = 0; i < N; i++) {
    if (pixels[i].r !== q[i].r || pixels[i].g !== q[i].g || pixels[i].b !== q[i].b) { ok = false; break; }
  }
  check("G=13 量化像素 LZH round-trip 无损", ok);

  // 归一化 round-trip：量化/归一化 → 压缩 → 解压 → 还原量化像素
  const qn = q.map((p) => ({ r: Math.round(p.r / G), g: Math.round(p.g / G), b: Math.round(p.b / G) }));
  const file2 = photoToLzHuff(qn, W, H);
  const { pixels: p2 } = lzHuffToPhoto(file2);
  let ok2 = true;
  for (let i = 0; i < N; i++) {
    if (p2[i].r !== qn[i].r || p2[i].g !== qn[i].g || p2[i].b !== qn[i].b) { ok2 = false; break; }
  }
  check("G=13 归一化 round-trip 无损", ok2);
}

// ---- [2] 率失真曲线 ----
console.log("\n[2] 率失真表：量化粒度 G → PSNR → bit/px（数据流）");
{
  // 量化粒度扫描（三进制量级粒度 3^k + 中间值，覆盖近无损到粗量化）
  const GRANS = [3, 5, 7, 9, 13, 18, 27, 41, 54, 81, 121];
  const rows = [];
  for (const G of GRANS) {
    const q = quantize(px, G);
    const psnr = psnrOf(q, px, N);

    // 三进制：LZH 管线版（真实可用格式）
    const tBits = ternaryLossyLzh(px, W, H, N, G);
    const tBpp = tBits / N;

    // 三进制：极限版（逐行最优预测 + 算术编码，verify74 下界方法）
    const tlBits = ternaryLossyLimit(px, W, H, N, G);
    const tlBpp = tlBits / N;

    // 二进制：同量化 + Sub + DEFLATE
    const bBits = binDeflate(q, W, N);
    const bBpp = bBits / N;

    rows.push({ G, psnr, tBpp, tlBpp, bBpp, ratio: tBpp / bBpp, ratioLimit: tlBpp / bBpp });
  }

  console.log(`  ${"G".padStart(5)} ${"PSNR".padStart(7)} ${"LZH".padStart(8)} ${"极限".padStart(8)} ${"二进制".padStart(8)} ${"LZH/二".padStart(7)} ${"极限/二".padStart(7)}  质量档`);
  console.log("  " + "-".repeat(66));
  for (const r of rows) {
    const band = r.psnr >= 40 ? "近无损" : r.psnr >= 35 ? "高质量" : r.psnr >= 30 ? "中质量" : r.psnr >= 25 ? "低质量" : "粗图";
    console.log(`  ${String(r.G).padStart(5)} ${r.psnr.toFixed(2).padStart(7)} ${r.tBpp.toFixed(2).padStart(8)} ${r.tlBpp.toFixed(2).padStart(8)} ${r.bBpp.toFixed(2).padStart(8)} ${r.ratio.toFixed(2).padStart(7)} ${r.ratioLimit.toFixed(2).padStart(7)}  ${band}`);
  }

  // 关键判断：极限版（无 token 开销）应接近二进制；LZH 版落后主因是 token 结构开销
  const anyWorseL = rows.filter((r) => r.ratioLimit > 1.02);
  check("三进制极限 ≤1.02× 二进制（进制本身不劣）", anyWorseL.length === 0, anyWorseL.length ? anyWorseL.map((r) => `G=${r.G} ${r.ratioLimit.toFixed(2)}×`).join(" ") : "全档赢/平");
  // 中低质量档极限版有明显优势？
  const mid = rows.filter((r) => r.psnr >= 25 && r.psnr <= 40);
  const best = mid.reduce((a, b) => (b.ratioLimit < a.ratioLimit ? b : a), mid[0]);
  check("中低质量档三进制极限有优势（≤0.90×）", best.ratioLimit <= 0.90, `最佳 G=${best.G} PSNR=${best.psnr.toFixed(1)} 比值=${best.ratioLimit.toFixed(3)}`);
  // LZH 落后主因验证：token 结构开销（LZH/极限 差值）
  const overhead = rows.map((r) => ({ G: r.G, ov: (r.tBpp - r.tlBpp) / r.tlBpp }));
  const avgOv = overhead.reduce((s, o) => s + o.ov, 0) / overhead.length;
  check("LZH 落后主因 = token 结构开销（LZH 比极限平均多 >15%）", avgOv > 0.15, `平均 ${(avgOv * 100).toFixed(0)}%`);

  // 输出汇总 JSON 到 _tmp_out（供后续图表）
  const outDir = path.resolve("_tmp_out");
  if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, "verify77_rd.json"), JSON.stringify(rows, null, 2));
  console.log(`  📊 数据已存 _tmp_out/verify77_rd.json`);
}

// ---- [3] 与无损下界的位置关系（参考线）----
console.log("\n[3] 参考：无损下界 = 14.63~14.71 bit/px（verify74），有损可远低于此");
{
  // 低质量档（G=81）三进制 vs 无损下界
  const q = quantize(px, 81);
  const tBits = ternaryLossyLzh(px, W, H, N, 81);
  const tlBits = ternaryLossyLimit(px, W, H, N, 81);
  const bpp = tBits / N;
  const bppL = tlBits / N;
  const psnr = psnrOf(q, px, N);
  console.log(`  G=81: PSNR=${psnr.toFixed(2)}dB 三进制LZH ${bpp.toFixed(2)} / 极限 ${bppL.toFixed(2)} bit/px = 无损下界(14.7) 的 ${(bppL / 14.7 * 100).toFixed(0)}%`);
  check("粗量化下三进制 << 无损下界（有损赛道空间大）", bppL < 14.7 * 0.6, `${bppL.toFixed(2)} vs ${(14.7 * 0.6).toFixed(2)}`);
}

console.log(`\n结果: ${pass} 通过, ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
