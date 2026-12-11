/**
 * verify92：Paeth 三邻预测 大图实测（1024×1024）
 *
 * 待办（任务 Z-P2-008）：实现 Paeth 三邻预测 大图实测确认反超稳健 文档同步归档。
 * 目标：验证 .tphoto-lzh2d（每通道自适应 Sub/Up/Paeth + LZ77 + Huffman）
 * 在 1024×1024 大图上仍反超 PNG(Sub+DEFLATE)，且反超比例不随尺寸退化（稳健）。
 *
 * 验证：
 * 1. 三图（平滑/细节/真实照片 1024×1024）round-trip 无损
 * 2. 1024×1024：photoToLzHuff2D vs PNG——全部反超
 * 3. 512 vs 1024 反超比例对比（稳健性：不随尺寸退化）
 * 4. 方向分布 + 压缩耗时
 */

import fs from "node:fs";
import zlib from "node:zlib";
import { PNG } from "pngjs";
import {
  photoToLzHuff2D, lzHuff2DToPhoto, inspectLzHuff2D,
} from "./dist/core/trit2DPredict.js";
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
/** 加载真实照片（1024×1024），返回像素数组 */
function loadPhoto() {
  const p = PNG.sync.read(fs.readFileSync("assets/A_colorful_photograph_of_a_tro_2026-08-11T13-38-21.png"));
  const px = [];
  for (let y = 0; y < p.height; y++) for (let x = 0; x < p.width; x++) {
    const i = (y * p.width + x) * 4;
    px.push({ r: p.data[i], g: p.data[i + 1], b: p.data[i + 2] });
  }
  return { px, W: p.width, H: p.height };
}
/** 中心裁剪到 S×S */
function cropCenter(px, W, H, S) {
  const x0 = Math.floor((W - S) / 2), y0 = Math.floor((H - S) / 2);
  const out = [];
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) out.push(px[(y0 + y) * W + (x0 + x)]);
  return out;
}
/** PNG 基线：Sub filter（逐像素差分，行首保留原值）+ DEFLATE */
function pngBaseline(px, W, H) {
  const N = W * H;
  const buf = Buffer.alloc(N * 3);
  for (let i = 0; i < N; i++) {
    const p = px[i], prev = px[i - 1] ?? { r: 0, g: 0, b: 0 };
    const isRowStart = i % W === 0;
    buf[i * 3] = isRowStart ? p.r : (p.r - prev.r + 256) % 256;
    buf[i * 3 + 1] = isRowStart ? p.g : (p.g - prev.g + 256) % 256;
    buf[i * 3 + 2] = isRowStart ? p.b : (p.b - prev.b + 256) % 256;
  }
  return (zlib.deflateSync(buf).length * 8) / (W * H);
}
/** 提取 .tphoto-lzh2d 的数据 trit 流（跳过方向标记行） */
function extractData(file) {
  const lines = file.split("\n");
  const segs = [[], [], []];
  let cur = -1;
  for (const l of lines) {
    const t = l.trim();
    const m = t.match(/^(R|G|B)(?:\s+(sub|up|paeth))?$/i);
    if (m) {
      cur = { R: 0, G: 1, B: 2 }[m[1].toUpperCase()];
      continue;
    }
    if (cur >= 0 && /^[Tt01]+$/.test(t)) segs[cur].push(t);
  }
  return segs.map((s) => s.join("")).join("");
}
function packBits(stream) {
  const trits = [...stream].map((c) => (c === "T" || c === "t" ? -1 : c === "1" ? 1 : 0));
  let t = 0;
  for (let i = 0; i < trits.length; i += 2048) t += tritsToBits(trits.slice(i, i + 2048)).length;
  return t;
}

console.log("== Paeth 三邻预测 大图实测（1024×1024）==");

// 图集：合成平滑 / 合成细节 / 真实照片
const photo = loadPhoto();
const DATASETS = [
  { name: "合成平滑图", px: genSmooth, kind: "gen" },
  { name: "合成细节噪声图", px: genDetail, kind: "gen" },
  { name: "真实照片", px: photo, kind: "photo" },
];

function measure(name, px, W, H) {
  const t0 = Date.now();
  const file = photoToLzHuff2D(px, W, H);
  const ms = Date.now() - t0;
  // round-trip 无损
  const { pixels } = lzHuff2DToPhoto(file);
  let lossless = true;
  for (let i = 0; i < px.length; i++) {
    if (pixels[i].r !== px[i].r || pixels[i].g !== px[i].g || pixels[i].b !== px[i].b) { lossless = false; break; }
  }
  const insp = inspectLzHuff2D(file);
  const bpp = packBits(extractData(file)) / (W * H);
  const pngBpp = pngBaseline(px, W, H);
  return {
    name, W, H, lossless, bpp, pngBpp,
    ratio: bpp / pngBpp,
    dirs: insp.perChannel.map((c) => `${c.label}=${c.dir}`).join(" "),
    ms,
    file,
  };
}

// [1] 1024×1024 三图 round-trip 无损
console.log("\n[1] 1024×1024 三图 round-trip 无损");
{
  for (const ds of DATASETS) {
    const { px, W, H } = ds.kind === "photo" ? ds.px : { px: ds.px(1024, 1024), W: 1024, H: 1024 };
    const r = measure(ds.name, px, W, H);
    check(`${ds.name} 1024×1024 无损`, r.lossless);
  }
}

// [2] 512 vs 1024 对比（稳健性核心）
console.log("\n[2] 512 vs 1024：Paeth 自适应 vs PNG（反超稳健性）");
{
  const rows = [];
  for (const ds of DATASETS) {
    for (const S of [512, 1024]) {
      let px, W, H;
      if (ds.kind === "photo") {
        if (S === 1024) { px = ds.px.px; W = ds.px.W; H = ds.px.H; }
        else { W = S; H = S; px = cropCenter(ds.px.px, ds.px.W, ds.px.H, S); }
      } else {
        W = S; H = S; px = ds.px(S, S);
      }
      const r = measure(ds.name, px, W, H);
      rows.push(r);
    }
  }
  // 表格输出
  console.log("  图名 | 尺寸 | 三进制 bpp | PNG bpp | 比值 | 方向 | 耗时");
  for (const r of rows) {
    console.log(`  ${r.name} | ${r.W}×${r.H} | ${r.bpp.toFixed(3)} | ${r.pngBpp.toFixed(3)} | ${r.ratio.toFixed(3)}× | ${r.dirs} | ${r.ms}ms`);
  }
  // 断言：1024 全部反超
  for (const ds of DATASETS) {
    const r1024 = rows.find((r) => r.name === ds.name && r.W === 1024);
    check(`${ds.name} 1024×1024 反超 PNG`, r1024.ratio < 1, `${r1024.ratio.toFixed(3)}×`);
  }
  // 断言：反超比例不随尺寸退化（1024 ratio ≤ 512 ratio × 1.05）
  for (const ds of DATASETS) {
    const r512 = rows.find((r) => r.name === ds.name && r.W === 512);
    const r1024 = rows.find((r) => r.name === ds.name && r.W === 1024);
    const drift = r1024.ratio / r512.ratio;
    check(`${ds.name} 反超比例不退化（512→1024）`, drift <= 1.05, `drift=${drift.toFixed(3)} (512:${r512.ratio.toFixed(3)}×→1024:${r1024.ratio.toFixed(3)}×)`);
  }
}

// [3] 1024×1024 文件体量参考（真实可落地性）
console.log("\n[3] 1024×1024 文件体量参考");
{
  for (const ds of DATASETS) {
    const { px, W, H } = ds.kind === "photo" ? ds.px : { px: ds.px(1024, 1024), W: 1024, H: 1024 };
    const r = measure(ds.name, px, W, H);
    const bytes = Math.ceil(packBits(extractData(r.file)) / 8);
    console.log(`  ${ds.name}: 文本文件 ${KB(r.file.length)} | 打包后约 ${KB(bytes)} | ${r.ms}ms`);
  }
}

console.log(`\n结果: ${pass} 通过, ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
