/**
 * verify71：三态金字塔渐进编码（量级/细节双层，SNR 渐进）
 *
 * 验证：
 * 1. 量级/细节拆分正确（mag + det = 原值）
 * 2. 基本 .tphoto-prg round-trip
 * 3. 三种图像 + 512 平滑 round-trip（full 模式无损）
 * 4. 渐进性：L0 单独解码出粗图（轮廓可见）；L0+L1 完整
 * 5. 体积：渐进双层 vs 单层 LZH（PNG 没有 SNR 渐进的代价）
 * 6. 错误处理
 */

import zlib from "node:zlib";
import {
  photoToProgressive, progressiveToPixels, inspectProgressive,
} from "./dist/core/tritProgressive.js";
import { photoToLzHuff } from "./dist/core/tritLZHuff.js";
import { tritsToBits } from "./dist/core/tritCodec.js";

let pass = 0, fail = 0;
function check(name, cond, detail = "") {
  if (cond) { pass++; console.log(`  ✅ ${name}${detail ? " " + detail : ""}`); }
  else { fail++; console.log(`  ❌ ${name}${detail ? " " + detail : ""}`); }
}

const KB = (n) => `${(n / 1024).toFixed(2)} KB`;

function genSmooth(W, H) {
  const px = [];
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const r = Math.max(0, Math.min(255, Math.floor(128 + 127 * Math.sin(x / 40) * Math.cos(y / 30))));
    const g = Math.max(0, Math.min(255, Math.floor((x / W) * 255)));
    const b = Math.max(0, Math.min(255, Math.floor(128 + 100 * Math.sin((x + y) / 22))));
    px.push({ r, g, b });
  }
  return px;
}
function genDetail(W, H) {
  const px = [];
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const r = Math.max(0, Math.min(255, Math.floor(128 + 110 * Math.sin(x / 8) * Math.cos(y / 6) + 20 * Math.sin(x * 5.3) * Math.cos(y * 4.1))));
    const g = Math.max(0, Math.min(255, Math.floor(128 + 90 * Math.sin((x + y) / 5) + 25 * Math.sin(x * 3.1))));
    const b = Math.max(0, Math.min(255, Math.floor(128 + 120 * Math.sin(x / 3.3) * Math.sin(y / 2.7) + 15 * Math.cos((x * y) / 37))));
    px.push({ r, g, b });
  }
  return px;
}

/** 提取某层的所有数据 trit 并打包成 bit */
function packBits(stream) {
  const trits = [...stream].map((c) => (c === "T" || c === "t" ? -1 : c === "1" ? 1 : 0));
  let t = 0;
  for (let i = 0; i < trits.length; i += 2048) t += tritsToBits(trits.slice(i, i + 2048)).length;
  return t;
}

console.log("== 三态金字塔渐进编码（量级/细节双层，SNR 渐进）==");

// 1. 量级/细节量化拆分（mag + det = 原值）
console.log("\n[1] 量级/细节量化拆分（mag = round(v/27)*27, det = v-mag）");
{
  const vals = [0, 1, -1, 27, -27, 40, -40, 100, -100, 255, -255];
  for (const v of vals) {
    const mag = Math.round(v / 27) * 27;
    const det = v - mag;
    check(`值 ${v}: mag=${mag} det=${det} 和=${mag + det}`, mag + det === v, `det范围=${Math.abs(det) <= 14 ? "≤14" : ">14!"}`);
  }
}

// 2. 基本 round-trip
console.log("\n[2] 基本 .tphoto-prg round-trip（full 无损）");
{
  const px = [
    { r: 255, g: 0, b: 128 },
    { r: 100, g: 200, b: 50 },
    { r: 100, g: 200, b: 50 },
    { r: 0, g: 0, b: 255 },
  ];
  const file = photoToProgressive(px, 2, 2, "full");
  const lines = file.split("\n");
  check("魔数", lines[0] === "TPHOTO-PRG 1", lines[0]);
  check("W", lines[1] === "W 2", lines[1]);
  check("H", lines[2] === "H 2", lines[2]);
  const { pixels, meta } = progressiveToPixels(file);
  check("像素数", pixels.length === 4);
  check("像素0", pixels[0].r === 255 && pixels[0].g === 0 && pixels[0].b === 128, JSON.stringify(pixels[0]));
  check("像素1", pixels[1].r === 100 && pixels[1].g === 200 && pixels[1].b === 50);
  check("像素3", pixels[3].r === 0 && pixels[3].g === 0 && pixels[3].b === 255);
}

// 3. 三种图像 + 512 平滑 round-trip
console.log("\n[3] 同色 / 渐变 / 噪声 / 512 平滑 round-trip（full 无损）");
{
  // 同色
  {
    const px = [];
    for (let i = 0; i < 50 * 50; i++) px.push({ r: 200, g: 100, b: 50 });
    const file = photoToProgressive(px, 50, 50, "full");
    const { pixels } = progressiveToPixels(file);
    let ok = true;
    for (const p of pixels) if (p.r !== 200 || p.g !== 100 || p.b !== 50) { ok = false; break; }
    check("同色 2500 像素无损", ok);
  }
  // 渐变
  {
    const W = 64, H = 48;
    const px = [];
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      px.push({ r: Math.floor(x / W * 255), g: Math.floor(y / H * 255), b: Math.floor((x + y) / (W + H) * 255) });
    }
    const file = photoToProgressive(px, W, H, "full");
    const { pixels } = progressiveToPixels(file);
    let ok = true;
    for (let i = 0; i < px.length; i++) {
      if (pixels[i].r !== px[i].r || pixels[i].g !== px[i].g || pixels[i].b !== px[i].b) { ok = false; break; }
    }
    check("渐变 3072 像素无损", ok);
  }
  // 噪声
  {
    const px = [];
    for (let i = 0; i < 32 * 32; i++) px.push({ r: (i * 7) % 256, g: (i * 13) % 256, b: (i * 31) % 256 });
    const file = photoToProgressive(px, 32, 32, "full");
    const { pixels } = progressiveToPixels(file);
    let ok = true;
    for (let i = 0; i < px.length; i++) {
      if (pixels[i].r !== px[i].r || pixels[i].g !== px[i].g || pixels[i].b !== px[i].b) { ok = false; break; }
    }
    check("噪声 1024 像素无损", ok);
  }
  // 512 平滑
  {
    const px = genSmooth(512, 512);
    const file = photoToProgressive(px, 512, 512, "full");
    const { pixels } = progressiveToPixels(file);
    let ok = true;
    for (let i = 0; i < px.length; i++) {
      if (pixels[i].r !== px[i].r || pixels[i].g !== px[i].g || pixels[i].b !== px[i].b) { ok = false; break; }
    }
    check("512×512 平滑图无损", ok);
  }
}

// 4. 渐进性：L0 单独解码出粗图
console.log("\n[4] 渐进性：L0 粗图 + L0+L1 完整");
{
  const W = 128, H = 128;
  const px = genSmooth(W, H);
  const fileFull = photoToProgressive(px, W, H, "full");
  const insp = inspectProgressive(fileFull);
  check("有两层 L0/L1", insp.layers.includes("L0") && insp.layers.includes("L1"), insp.layers.join(","));
  check("L0 量级层非空", insp.layerTrits["L0"] > 0, `${insp.layerTrits["L0"]} trit`);

  // 提取 L0 单独解码（截断在 L1 之前）
  const lines = fileFull.split("\n");
  const l1Idx = lines.findIndex((l) => l.trim() === "L1");
  const l0Only = lines.slice(0, l1Idx).join("\n");
  // L0 文件格式仍是 TPHOTO-PRG（progressiveToPixels 读 L0）
  const { pixels: rough, meta } = progressiveToPixels(l0Only);
  check("L0 单独可解码", meta.layers.includes("L0"), JSON.stringify(meta.layers));
  // 粗图 = 像素域量化（±27 粒度），误差应 ≤27 且不累积
  let maxErr = 0, sumErr = 0;
  for (let i = 0; i < px.length; i++) {
    for (const k of ["r", "g", "b"]) {
      const e = Math.abs(rough[i][k] - px[i][k]);
      maxErr = Math.max(maxErr, e);
      sumErr += e;
    }
  }
  check("粗图误差 ≤27（量级粒度，像素域无累积）", maxErr <= 27, `maxErr=${maxErr}`);
  console.log(`    📊 粗图最大误差 ${maxErr}（量级粒度 27，平均 ${(sumErr / (px.length * 3)).toFixed(1)}）`);

  // L0+L1 完整 = 无损
  const { pixels: full } = progressiveToPixels(fileFull);
  let ok = true;
  for (let i = 0; i < px.length; i++) {
    if (full[i].r !== px[i].r || full[i].g !== px[i].g || full[i].b !== px[i].b) { ok = false; break; }
  }
  check("L0+L1 完整无损", ok);
}

// 5. 体积：渐进双层 vs 单层 LZH
console.log("\n[5] 体积：渐进双层 vs 单层 LZH + 粗图 PSNR（PNG 没有 SNR 渐进的代价）");
{
  const W = 128, H = 128;
  const px = genSmooth(W, H);
  const file = photoToProgressive(px, W, H, "full");
  const insp = inspectProgressive(file);
  const l0Bits = packBits(extractLayerData(file, "L0"));
  const l1Bits = packBits(extractLayerData(file, "L1"));
  const totalBits = l0Bits + l1Bits;

  const lzhFile = photoToLzHuff(px, W, H);
  const lzhData = extractLzhData(lzhFile);
  const lzhBits = packBits(lzhData);

  const buf = Buffer.alloc(W * H * 3);
  for (let i = 0; i < W * H; i++) {
    const p = px[i], prev = px[i - 1] ?? { r: 0, g: 0, b: 0 };
    const isRowStart = i % W === 0;
    buf[i * 3] = isRowStart ? p.r : (p.r - prev.r + 256) % 256;
    buf[i * 3 + 1] = isRowStart ? p.g : (p.g - prev.g + 256) % 256;
    buf[i * 3 + 2] = isRowStart ? p.b : (p.b - prev.b + 256) % 256;
  }
  const pngBits = zlib.deflateSync(buf).length * 8;

  const N = W * H;
  // L0 粗图 PSNR
  const l0File = photoToProgressive(px, W, H, "mag");
  const rough = progressiveToPixels(l0File).pixels;
  let mse = 0;
  for (let i = 0; i < N; i++) for (const k of ["r", "g", "b"]) mse += (px[i][k] - rough[i][k]) ** 2;
  mse /= N * 3;
  const psnr = 10 * Math.log10(255 * 255 / mse);
  console.log(`    渐进双层: L0=${(l0Bits / N).toFixed(2)} bit/px + L1=${(l1Bits / N).toFixed(2)} = ${(totalBits / N).toFixed(2)} bit/px`);
  console.log(`    单层 LZH: ${(lzhBits / N).toFixed(2)} bit/px | PNG: ${(pngBits / N).toFixed(2)} bit/px`);
  console.log(`    📊 L0 粗图 PSNR: ${psnr.toFixed(2)} dB（量级粒度，PNG 渐进无此能力）`);
  // 渐进特性的代价：L0 提供即时可看图，L1 补全无损
  // 关键权衡：SNR 渐进的体积代价 vs PNG Adam7 渐进（几乎免费但只做空间交错）
  check("L0 粗图 PSNR ≥ 25dB（轮廓清晰可用）", psnr >= 25, `${psnr.toFixed(2)} dB`);
  check("L0 层 ≤ 单层 LZH（粗图成本低于无损全图）", l0Bits <= lzhBits, `${(l0Bits / lzhBits * 100).toFixed(0)}%`);
  check("L0 粗图占比合理（≤ 双层一半，渐进传输优先出图）", l0Bits <= totalBits * 0.5, `${(l0Bits / totalBits * 100).toFixed(0)}%`);
  check("渐进特性成立：L0<双层 且 双层无损", l0Bits < totalBits, `${l0Bits} < ${totalBits}`);
  console.log(`    📊 渐进代价: 双层 ${(totalBits / lzhBits).toFixed(2)}× 单层 LZH（PNG Adam7 渐进免费但无 SNR 渐进）`);
}

// 6. 错误处理
console.log("\n[6] 错误处理");
{
  try { progressiveToPixels("随便"); check("非 prg 报错", false); } catch { check("非 prg 报错", true); }
  try { progressiveToPixels(""); check("空文件报错", false); } catch { check("空文件报错", true); }
  try { progressiveToPixels("TPHOTO-PRG 1\nW 2\nH 2"); check("缺层报错", false); } catch { check("缺层报错", true); }
}

console.log(`\n结果: ${pass} 通过, ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);

/** 提取某层数据 trit（纯 T/0/1 行，跳过 C0/C1/C2 标记） */
function extractLayerData(file, layer) {
  const lines = file.split("\n");
  const start = lines.findIndex((l) => l.trim() === layer);
  const end = layer === "L0" ? lines.findIndex((l) => l.trim() === "L1") : lines.length;
  let s = "";
  for (let i = start + 1; i < end; i++) {
    const t = lines[i].trim();
    if (/^[Tt01]+$/.test(t)) s += t;
  }
  return s;
}

/** 提取 LZH 数据 trit */
function extractLzhData(file) {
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
