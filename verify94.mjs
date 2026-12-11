/**
 * verify94：行级自适应方向（lzh2d v2）大图实测
 *
 * 待办（第 69 场）：lzh2d 升级行级自适应方向（PNG 同款，追平真实照片）。
 * 背景：verify92 发现真实照片全通道单方向落后 PNG ~1.28×（PNG 已贴信息论下界）；
 * verify74 已证"逐行最优预测+算术编码"可达下界≈PNG。
 * verify94 把逐行自适应落到真实格式（LZ77+token Huffman）：每通道每行独立选 Sub/Up/Paeth。
 *
 * 验证：
 * 1. v2 三图（平滑/细节/真实照片）512+1024 round-trip 无损
 * 2. 真实照片：v2(行级) vs v1(全局) vs PNG——行级是否追平
 * 3. 合成图：v2 是否保持反超（不退化）
 * 4. 方向流开销量级 + 方向分布统计
 */

import fs from "node:fs";
import zlib from "node:zlib";
import { PNG } from "pngjs";
import {
  photoToLzHuff2D, photoToLzHuff2DL, lzHuff2DToPhoto, inspectLzHuff2D,
} from "./dist/core/trit2DPredict.js";
import { tritsToBits } from "./dist/core/tritCodec.js";

let pass = 0, fail = 0;
function check(name, cond, detail = "") {
  if (cond) { pass++; console.log(`  ✅ ${name}${detail ? " " + detail : ""}`); }
  else { fail++; console.log(`  ❌ ${name}${detail ? " " + detail : ""}`); }
}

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
function loadPhoto() {
  const p = PNG.sync.read(fs.readFileSync("assets/A_colorful_photograph_of_a_tro_2026-08-11T13-38-21.png"));
  const px = [];
  for (let y = 0; y < p.height; y++) for (let x = 0; x < p.width; x++) {
    const i = (y * p.width + x) * 4;
    px.push({ r: p.data[i], g: p.data[i + 1], b: p.data[i + 2] });
  }
  return { px, W: p.width, H: p.height };
}
function cropCenter(px, W, H, S) {
  const x0 = Math.floor((W - S) / 2), y0 = Math.floor((H - S) / 2);
  const out = [];
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) out.push(px[(y0 + y) * W + (x0 + x)]);
  return out;
}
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
/** 提取数据 trit 流（通道标记行兼容 v1 全局方向 / v2 方向流） */
function extractData(file) {
  const lines = file.split("\n");
  const segs = [[], [], []];
  let cur = -1;
  for (const l of lines) {
    const t = l.trim();
    const m = t.match(/^(R|G|B)(?:\s+\S+)?$/i);
    if (m) { cur = { R: 0, G: 1, B: 2 }[m[1].toUpperCase()]; continue; }
    if (cur >= 0 && /^[Tt01]+$/.test(t)) segs[cur].push(t);
  }
  return segs.map((s) => s.join("")).join("");
}
/** 提取 v2 方向流（通道标记行里的 T/0/1 串） */
function extractDirs(file) {
  let dirs = "";
  for (const l of file.split("\n")) {
    const m = l.trim().match(/^[RGB]\s+(.+)$/i);
    if (m && /^[Tt01]+$/.test(m[1])) dirs += m[1];
  }
  return dirs;
}
function packBits(stream) {
  const trits = [...stream].map((c) => (c === "T" || c === "t" ? -1 : c === "1" ? 1 : 0));
  let t = 0;
  for (let i = 0; i < trits.length; i += 2048) t += tritsToBits(trits.slice(i, i + 2048)).length;
  return t;
}

const photo = loadPhoto();
const DATASETS = [
  { name: "合成平滑图", px: genSmooth, kind: "gen" },
  { name: "合成细节噪声图", px: genDetail, kind: "gen" },
  { name: "真实照片", px: photo, kind: "photo" },
];

/** 同时跑 v1 / v2(abs) / v2(entropy)，返回对比行 */
function measureRow(ds, S) {
  let px, W, H;
  if (ds.kind === "photo") {
    if (S === 1024) { px = ds.px.px; W = ds.px.W; H = ds.px.H; }
    else { W = S; H = S; px = cropCenter(ds.px.px, ds.px.W, ds.px.H, S); }
  } else { W = S; H = S; px = ds.px(S, S); }
  const pngBpp = pngBaseline(px, W, H);
  const run = (enc) => {
    const t0 = Date.now();
    const file = enc(px, W, H);
    const ms = Date.now() - t0;
    const { pixels } = lzHuff2DToPhoto(file);
    let lossless = true;
    for (let i = 0; i < px.length; i++) {
      if (pixels[i].r !== px[i].r || pixels[i].g !== px[i].g || pixels[i].b !== px[i].b) { lossless = false; break; }
    }
    const dataBits = packBits(extractData(file));
    const dirBits = packBits(extractDirs(file));
    return {
      file, ms, lossless,
      bppData: dataBits / (W * H),
      bppTotal: (dataBits + dirBits) / (W * H),
      dirBits,
      insp: inspectLzHuff2D(file),
    };
  };
  const v1 = run(photoToLzHuff2D);
  const v2a = run((p) => photoToLzHuff2DL(p, W, H, "abs"));
  const v2e = run((p) => photoToLzHuff2DL(p, W, H, "entropy"));
  return {
    name: ds.name, W, H, pngBpp, v1, v2a, v2e,
    r1: v1.bppTotal / pngBpp,     // v1 全局方向总比值
    r2a: v2a.bppTotal / pngBpp,   // v2 行级(abs) 总比值
    r2e: v2e.bppTotal / pngBpp,   // v2 行级(entropy) 总比值
  };
}

console.log("== 行级自适应方向（lzh2d v2）大图实测 ==");

// [1] round-trip 无损（abs / entropy 双启发式）
console.log("\n[1] v2 三图 × 两尺寸 round-trip 无损");
{
  for (const ds of DATASETS) {
    for (const S of [512, 1024]) {
      const r = measureRow(ds, S);
      check(`${r.name} ${r.W}×${r.H} v2(abs) 无损`, r.v2a.lossless);
      check(`${r.name} ${r.W}×${r.H} v2(entropy) 无损`, r.v2e.lossless);
    }
  }
}

// [2] v1 vs v2(abs) vs v2(entropy) vs PNG 全表
console.log("\n[2] v1(全局) vs v2(abs) vs v2(entropy) vs PNG(Sub+DEFLATE)");
{
  console.log("  图名 | 尺寸 | PNG bpp | v1 | v2(abs) | v2(entropy) | entropy方向分布 | 耗时");
  for (const ds of DATASETS) {
    for (const S of [512, 1024]) {
      const r = measureRow(ds, S);
      const dirs = r.v2e.insp.perChannel.map((c) => `${c.label}:${c.dir}`).join(" ");
      console.log(
        `  ${r.name} | ${r.W}×${r.H} | ${r.pngBpp.toFixed(3)} | ${r.r1.toFixed(3)}× | ${r.r2a.toFixed(3)}× | ${r.r2e.toFixed(3)}× | ${dirs} | ${r.v2e.ms}ms`
      );
    }
  }
}

// [3] 断言
console.log("\n[3] 断言");
{
  for (const ds of DATASETS) {
    for (const S of [512, 1024]) {
      const r = measureRow(ds, S);
      check(
        `${ds.name} ${r.W}×${r.H}: v2(entropy) ≤ v2(abs)`,
        r.r2e <= r.r2a + 0.001,
        `abs ${r.r2a.toFixed(3)}× → entropy ${r.r2e.toFixed(3)}×`
      );
    }
  }
  // 真实照片：行级方向是否比全局方向改善（无论启发式）
  {
    const r512 = measureRow(DATASETS[2], 512);
    const r1024 = measureRow(DATASETS[2], 1024);
    check("真实照片 512: v2 ≤ v1", Math.min(r512.r2a, r512.r2e) <= r512.r1 + 0.001, `v1 ${r512.r1.toFixed(3)}× → min ${Math.min(r512.r2a, r512.r2e).toFixed(3)}×`);
    check("真实照片 1024: v2 ≤ v1", Math.min(r1024.r2a, r1024.r2e) <= r1024.r1 + 0.001, `v1 ${r1024.r1.toFixed(3)}× → min ${Math.min(r1024.r2a, r1024.r2e).toFixed(3)}×`);
  }
  // 合成图反超保持
  for (const ds of DATASETS) {
    const r = measureRow(ds, 1024);
    check(`${ds.name} 1024: 最优 v2 反超 PNG`, Math.min(r.r2a, r.r2e) < 1, `min ${Math.min(r.r2a, r.r2e).toFixed(3)}×`);
  }
}

// [4] 方向流开销 + 方向统计细节
console.log("\n[4] 行级方向流开销（真实照片 1024, entropy）");
{
  const r = measureRow(DATASETS[2], 1024);
  const totalBits = r.v2e.bppTotal * r.W * r.H;
  console.log(`  方向流 ${r.v2e.dirBits} bit = ${(r.v2e.dirBits / totalBits * 100).toFixed(2)}% 总开销（${(r.v2e.dirBits / (r.W * r.H)).toFixed(4)} bit/px）`);
  console.log(`  数据 ${(totalBits - r.v2e.dirBits).toFixed(0)} bit + 方向 ${r.v2e.dirBits} bit = ${totalBits.toFixed(0)} bit`);
}

console.log(`\n结果: ${pass} 通过, ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
