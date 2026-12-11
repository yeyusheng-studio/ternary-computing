/**
 * verify69：三进制 2D 预测（上邻差分，PNG Up filter 等价物）
 *
 * 待办（discussion-log 第 46 场）：2D 预测是细节噪声图落后 PNG 12% 的解。
 *
 * 验证：
 * 1. toDiff2D / fromDiff2D round-trip
 * 2. 基本 .tphoto-lzh2d round-trip
 * 3. 三种图像 + 512×512 平滑图 round-trip
 * 4. 512×512 细节噪声图：2D 预测 vs 1D（Sub）对比 vs PNG——是否追平/反超
 * 5. 错误处理
 */

import zlib from "node:zlib";
import {
  photoToLzHuff2D, lzHuff2DToPhoto, inspectLzHuff2D, toDiff2D, fromDiff2D,
} from "./dist/core/trit2DPredict.js";
import { photoToLzHuff } from "./dist/core/tritLZHuff.js";
import { tritsToBits } from "./dist/core/tritCodec.js";

let pass = 0, fail = 0;
function check(name, cond, detail = "") {
  if (cond) { pass++; console.log(`  ✅ ${name}${detail ? " " + detail : ""}`); }
  else { fail++; console.log(`  ❌ ${name}${detail ? " " + detail : ""}`); }
}

const KB = (n) => `${(n / 1024).toFixed(2)} KB`;

/** 生成图 */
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

/** 从 .tphoto-lzh2d 文本提取数据行（纯 T/0/1；通道标记含方向） */
function extractData(file) {
  const lines = file.split("\n");
  const segs = [[], [], []];
  let cur = -1;
  for (const l of lines) {
    const t = l.trim();
    const m = t.match(/^(R|G|B)(?:\s+(sub|up))?$/i);
    if (m) {
      const idx = { R: 0, G: 1, B: 2 }[m[1].toUpperCase()];
      cur = idx;
      continue;
    }
    if (cur >= 0 && /^[Tt01]+$/.test(t)) segs[cur].push(t);
  }
  return segs.map((s) => s.join("")).join("");
}

/** 打包 bit */
function packBits(stream) {
  const trits = [...stream].map((c) => (c === "T" || c === "t" ? -1 : c === "1" ? 1 : 0));
  let t = 0;
  for (let i = 0; i < trits.length; i += 2048) t += tritsToBits(trits.slice(i, i + 2048)).length;
  return t;
}

console.log("== 三进制 2D 预测（上邻差分，PNG Up filter 等价物）==");

// 1. 2D 差分 round-trip
console.log("\n[1] toDiff2D / fromDiff2D round-trip");
{
  const px = [
    { r: 255, g: 0, b: 128 }, { r: 100, g: 200, b: 50 }, { r: 100, g: 200, b: 50 },
    { r: 0, g: 0, b: 255 }, { r: 10, g: 20, b: 30 }, { r: 40, g: 50, b: 60 },
  ];
  const diffs = toDiff2D(px, 3);
  const back = fromDiff2D(diffs, 3);
  let ok = true;
  for (let i = 0; i < px.length; i++) {
    if (back[i].r !== px[i].r || back[i].g !== px[i].g || back[i].b !== px[i].b) { ok = false; break; }
  }
  check("2D 差分 round-trip 无损", ok);
  // 第一行保留原值
  check("第一行保留原值", diffs[0].r === 255 && diffs[1].g === 200, JSON.stringify(diffs.slice(0, 3)));
  // 第二行是上邻差
  check("第二行上邻差", diffs[3].r === 0 - 255 && diffs[4].r === 10 - 100, `${diffs[3].r}, ${diffs[4].r}`);
}

// 2. 基本 round-trip
console.log("\n[2] 基本 .tphoto-lzh2d round-trip");
{
  const px = [
    { r: 255, g: 0, b: 128 },
    { r: 100, g: 200, b: 50 },
    { r: 100, g: 200, b: 50 },
    { r: 0, g: 0, b: 255 },
  ];
  const file = photoToLzHuff2D(px, 2, 2);
  const lines = file.split("\n");
  check("魔数", lines[0] === "TPHOTO-LZH2D 1", lines[0]);
  check("W", lines[1] === "W 2", lines[1]);
  check("H", lines[2] === "H 2", lines[2]);
  const { pixels, meta } = lzHuff2DToPhoto(file);
  check("像素数", pixels.length === 4);
  check("像素0", pixels[0].r === 255 && pixels[0].g === 0 && pixels[0].b === 128, JSON.stringify(pixels[0]));
  check("像素1", pixels[1].r === 100 && pixels[1].g === 200 && pixels[1].b === 50);
  check("像素3", pixels[3].r === 0 && pixels[3].g === 0 && pixels[3].b === 255);
}

// 3. 三种图像 + 512 平滑 round-trip
console.log("\n[3] 同色 / 渐变 / 噪声 round-trip");
{
  // 同色
  {
    const px = [];
    for (let i = 0; i < 50 * 50; i++) px.push({ r: 200, g: 100, b: 50 });
    const file = photoToLzHuff2D(px, 50, 50);
    const { pixels } = lzHuff2DToPhoto(file);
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
    const file = photoToLzHuff2D(px, W, H);
    const { pixels } = lzHuff2DToPhoto(file);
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
    const file = photoToLzHuff2D(px, 32, 32);
    const { pixels } = lzHuff2DToPhoto(file);
    let ok = true;
    for (let i = 0; i < px.length; i++) {
      if (pixels[i].r !== px[i].r || pixels[i].g !== px[i].g || pixels[i].b !== px[i].b) { ok = false; break; }
    }
    check("噪声 1024 像素无损", ok);
  }
}

// 4. 512×512 对比：2D vs 1D vs PNG
console.log("\n[4] 512×512：2D 预测 vs 1D(Sub) vs PNG");
{
  const W = 512, H = 512;
  const N = W * H;
  for (const [name, gen] of [["平滑图", genSmooth], ["细节噪声图", genDetail]]) {
    const px = gen(W, H);
    const file2D = photoToLzHuff2D(px, W, H);
    const { pixels } = lzHuff2DToPhoto(file2D);
    let ok = true;
    for (let i = 0; i < px.length; i++) {
      if (pixels[i].r !== px[i].r || pixels[i].g !== px[i].g || pixels[i].b !== px[i].b) { ok = false; break; }
    }
    check(`${name} round-trip 无损`, ok);

    const data2D = extractData(file2D);
    const bits2D = packBits(data2D);
    const bpp2D = bits2D / N;

    const file1D = photoToLzHuff(px, W, H);
    const data1D = extractData(file1D);
    const bpp1D = packBits(data1D) / N;

    const buf = Buffer.alloc(N * 3);
    for (let i = 0; i < N; i++) {
      const p = px[i], prev = px[i - 1] ?? { r: 0, g: 0, b: 0 };
      const isRowStart = i % W === 0;
      buf[i * 3] = isRowStart ? p.r : (p.r - prev.r + 256) % 256;
      buf[i * 3 + 1] = isRowStart ? p.g : (p.g - prev.g + 256) % 256;
      buf[i * 3 + 2] = isRowStart ? p.b : (p.b - prev.b + 256) % 256;
    }
    const pngBpp = (zlib.deflateSync(buf).length * 8) / N;

    console.log(`  [${name}] 2D=${bpp2D.toFixed(2)} bit/px | 1D=${bpp1D.toFixed(2)} | PNG=${pngBpp.toFixed(2)} | 2D/PNG=${(bpp2D / pngBpp).toFixed(2)}×`);
    check(`${name} 2D ≤ 1D（2D 预测应更优）`, bpp2D <= bpp1D, `${bpp2D.toFixed(2)} vs ${bpp1D.toFixed(2)}`);
  }
}

// 5. 错误处理
console.log("\n[5] 错误处理");
{
  try { lzHuff2DToPhoto("随便"); check("非 lzh2d 报错", false); } catch { check("非 lzh2d 报错", true); }
  try { lzHuff2DToPhoto(""); check("空文件报错", false); } catch { check("空文件报错", true); }
}

console.log(`\n结果: ${pass} 通过, ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
