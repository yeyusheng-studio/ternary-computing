/**
 * verify168 —— 抖动 vs 压缩的量化对比 + 无抖动压缩管线
 *
 * 背景：verify167 的 4.8× 是无抖动合成图的结果。抖动（Bayer ±4 级）会在大面积上
 * 制造高频纹理——观感更好，但熵更高、更难压。本实验量化这个取舍：
 *   同一张图两个版本（无抖动 / Bayer 抖动）→ 同一压缩管线（9 平面 + 自适应 RLE）
 *   → 对比压缩率；并验证无抖动版本的压缩流可驻池、解压无损。
 *
 * 结论用途：面板可提供"画质模式（抖动）/ 压缩模式（无抖动）"两档。
 */
import { TernaryFlatStore } from "./dist/core/ternaryFlatStore.js";
import { R1080RGB_W as W, R1080RGB_H as H } from "./dist/core/tc2System.js";
import { rgbLevel } from "./dist/core/tritRGB.js";
import { toBalancedTernary, fromBalancedTernary } from "./dist/core/ternary.js";

let pass = 0, fail = 0;
function ok(c, n, d = "") { if (c) { pass++; console.log(`  ✅ ${n}${d ? " —— " + d : ""}`); } else { fail++; console.log(`  ❌ ${n}${d ? " —— " + d : ""}`); } }
const PIX = W * H, RAW_TRITS = PIX * 9;

// Bayer 8×8
const BAYER = [
  [0, 32, 8, 40, 2, 34, 10, 42], [48, 16, 56, 24, 50, 18, 58, 26],
  [12, 44, 4, 36, 14, 46, 6, 38], [60, 28, 52, 20, 62, 30, 54, 22],
  [3, 35, 11, 43, 1, 33, 9, 41], [51, 19, 59, 27, 49, 17, 57, 25],
  [15, 47, 7, 39, 13, 45, 5, 37], [63, 31, 55, 23, 61, 29, 53, 21],
];
const bayerBias = (i) => (BAYER[Math.floor(i / W) % 8][i % 8] + 0.5) / 64 - 0.5;

// 合成"照片感"图：平滑渐变 + 结构 + 细节区 + 噪声块
const px = new Uint8ClampedArray(PIX * 4);
let seed = 987654321;
const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
for (let y = 0; y < H; y++) {
  for (let x = 0; x < W; x++) {
    const i = (y * W + x) * 4;
    const dx = x - W * 0.5, dy = y - H * 0.5;
    let r = 255 * (0.5 + 0.5 * Math.sin(x / 240)) * (0.7 + 0.3 * y / H);
    let g = 255 * (0.5 + 0.5 * Math.cos(y / 190));
    let b = Math.sqrt(dx * dx + dy * dy) < H * 0.3 ? 200 : 50;
    if ((x >> 6) % 2 === 0 && (y >> 6) % 2 === 1) { r *= 0.6; g *= 0.8; }  // 棋盘纹理（细节区）
    if (x > W * 0.85 && y > H * 0.85) { r = rnd() * 255; g = rnd() * 255; b = rnd() * 255; } // 噪声块
    px[i] = r; px[i + 1] = g; px[i + 2] = b; px[i + 3] = 255;
  }
}

/** 量化到 RGB27（可选 Bayer 抖动）→ 9 平面 */
function toPlanes(dither) {
  const planes = Array.from({ length: 9 }, () => []);
  for (let p = 0; p < PIX; p++) {
    const bias = dither ? bayerBias(p) * 8 : 0;
    const lv = [rgbLevel(px[p * 4] + bias), rgbLevel(px[p * 4 + 1] + bias), rgbLevel(px[p * 4 + 2] + bias)];
    for (let c = 0; c < 3; c++) {
      const s = toBalancedTernary(lv[c]).padStart(3, "0");
      for (let t = 0; t < 3; t++) planes[c * 3 + t].push(s[t]);
    }
  }
  return planes.map((a) => a.join(""));
}
/** RLE：1 trit 值 + 4 trit 位数 + 位数个 trit */
function rle(plane) {
  let out = "";
  let i = 0;
  while (i < plane.length) {
    const v = plane[i];
    let j = i + 1;
    while (j < plane.length && plane[j] === v) j++;
    const digits = toBalancedTernary(j - i);
    out += v + toBalancedTernary(digits.length).padStart(4, "0") + digits;
    i = j;
  }
  return out;
}
function compress(planes) {
  let out = "";
  let rleN = 0;
  for (const pl of planes) {
    const enc = rle(pl);
    if (enc.length < pl.length) { out += "1" + enc; rleN++; }
    else { out += "T" + pl; }
  }
  return { stream: out, rlePlanes: rleN };
}

console.log("=== verify168 · 抖动 vs 压缩 ===\n");
const A = compress(toPlanes(false));   // 无抖动
const B = compress(toPlanes(true));    // Bayer 抖动

const ratioA = RAW_TRITS / A.stream.length;
const ratioB = RAW_TRITS / B.stream.length;
console.log(`  无抖动：${A.stream.length.toLocaleString()} trit（${Math.ceil(A.stream.length / 9).toLocaleString()} 格）= ${ratioA.toFixed(2)}×（RLE 平面 ${A.rlePlanes}/9）`);
console.log(`  抖动  ：${B.stream.length.toLocaleString()} trit（${Math.ceil(B.stream.length / 9).toLocaleString()} 格）= ${ratioB.toFixed(2)}×（RLE 平面 ${B.rlePlanes}/9）\n`);

ok(A.stream.length < RAW_TRITS && B.stream.length < RAW_TRITS, "两版都可压缩");
ok(ratioA > ratioB, "无抖动版压缩率更高（抖动抬高熵的量化证据）",
  `${ratioA.toFixed(2)}× vs ${ratioB.toFixed(2)}×（抖动代价 ${((1 - ratioB / ratioA) * 100).toFixed(0)}%）`);
ok(ratioA >= 2, "无抖动版压缩率 ≥ 2×", `${ratioA.toFixed(2)}×`);

// 无抖动压缩流驻池 → 解压无损
const store = new TernaryFlatStore(14);
const start = 200000;
const stream = A.stream;
for (let i = 0; i < stream.length; i += 9) {
  store.raw.writeRawAt(start + i / 9, stream.slice(i, i + 9).padEnd(9, "0"));
}
let back = "";
for (let i = 0; i < Math.ceil(stream.length / 9); i++) back += store.raw.readAt(start + i) ?? "0";
back = back.slice(0, stream.length);
// 解码
function decodePlanes(s) {
  let i = 0;
  const out = [];
  for (let pi = 0; pi < 9; pi++) {
    const flag = s[i]; i++;
    if (flag === "T") { out.push(s.slice(i, i + PIX)); i += PIX; }
    else {
      let acc = "";
      while (acc.length < PIX) {
        const v = s[i];
        const n = fromBalancedTernary(s.slice(i + 1, i + 5));
        const len = fromBalancedTernary(s.slice(i + 5, i + 5 + n));
        acc += v.repeat(len);
        i += 5 + n;
      }
      out.push(acc);
    }
  }
  return out;
}
const origPlanes = toPlanes(false);
const dec = decodePlanes(back);
let bad = 0;
for (let pi = 0; pi < 9; pi++) if (dec[pi] !== origPlanes[pi]) bad++;
ok(bad === 0, "无抖动压缩流驻池 → 读回 → 解压逐 trit 无损", `bad=${bad}`);
ok(Math.ceil(stream.length / 9) < 4782969, "单帧压缩后池占用",
  `${Math.ceil(stream.length / 9).toLocaleString()} 格（${((Math.ceil(stream.length / 9) / 4782969) * 100).toFixed(1)}% of 3¹⁴）`);

console.log(`\n=== 结果: ${pass} 过 / ${fail} 挂 ===`);
console.log(`  抖动代价量化：无抖动 ${ratioA.toFixed(2)}× vs 抖动 ${ratioB.toFixed(2)}×——面板可提供"画质模式/压缩模式"两档`);
if (fail > 0) process.exit(1);