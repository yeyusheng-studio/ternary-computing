/**
 * verify70：Paeth 三邻预测（PNG Paeth filter 等价物）
 *
 * 待办（discussion-log 第 47 场）：Paeth 三邻预测（上/左/左上，进一步压细节图）。
 *
 * 验证：
 * 1. paeth / toDiffPaeth / fromDiffPaeth round-trip
 * 2. 基本 .tphoto-lzh2d round-trip（含 paeth 方向标记解析）
 * 3. 三种图像 + 512×512 round-trip
 * 4. 512×512 两图：Paeth 自适应 vs Sub/Up vs PNG——是否进一步反超
 * 5. 错误处理
 */

import zlib from "node:zlib";
import {
  photoToLzHuff2D, lzHuff2DToPhoto, inspectLzHuff2D,
  toDiffPaeth, fromDiffPaeth, paeth,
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

console.log("== Paeth 三邻预测（PNG Paeth filter 等价物）==");

// 1. paeth / 差分 round-trip
console.log("\n[1] paeth / toDiffPaeth / fromDiffPaeth round-trip");
{
  // paeth 基本行为：p=a+b-c，选 |p-候选| 最小的
  // paeth(7,5,6): p=6, |6-7|=1, |6-5|=1, |6-6|=0 → 选 c=6
  check("paeth(7,5,6)=6", paeth(7, 5, 6) === 6, String(paeth(7, 5, 6)));
  // paeth(10,20,15): p=15, |15-10|=5, |15-20|=5, |15-15|=0 → 选 c=15
  check("paeth(10,20,15)=15", paeth(10, 20, 15) === 15, String(paeth(10, 20, 15)));
  // paeth(5,9,7): p=7, |7-5|=2, |7-9|=2, |7-7|=0 → 选 c=7
  check("paeth(5,9,7)=7", paeth(5, 9, 7) === 7, String(paeth(5, 9, 7)));
  check("paeth(0,0,0)=0", paeth(0, 0, 0) === 0, String(paeth(0, 0, 0)));
  // 差分 round-trip
  const px = [
    { r: 255, g: 0, b: 128 }, { r: 100, g: 200, b: 50 }, { r: 100, g: 200, b: 50 },
    { r: 0, g: 0, b: 255 }, { r: 10, g: 20, b: 30 }, { r: 40, g: 50, b: 60 },
  ];
  const diffs = toDiffPaeth(px, 3);
  const back = fromDiffPaeth(diffs, 3);
  let ok = true;
  for (let i = 0; i < px.length; i++) {
    if (back[i].r !== px[i].r || back[i].g !== px[i].g || back[i].b !== px[i].b) { ok = false; break; }
  }
  check("Paeth 差分 round-trip 无损", ok);
  check("左上角保留原值", diffs[0].r === 255, JSON.stringify(diffs[0]));
}

// 2. 基本 round-trip
console.log("\n[2] 基本 .tphoto-lzh2d round-trip（含 paeth 方向）");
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
  const { pixels, meta } = lzHuff2DToPhoto(file);
  check("像素数", pixels.length === 4);
  check("像素0", pixels[0].r === 255 && pixels[0].g === 0 && pixels[0].b === 128, JSON.stringify(pixels[0]));
  check("像素1", pixels[1].r === 100 && pixels[1].g === 200 && pixels[1].b === 50);
  check("像素3", pixels[3].r === 0 && pixels[3].g === 0 && pixels[3].b === 255);
  const insp = inspectLzHuff2D(file);
  check("方向标记合法", insp.perChannel.every((c) => ["sub", "up", "paeth"].includes(c.dir)), insp.perChannel.map((c) => c.dir).join(","));
}

// 3. 三种图像 + 512 平滑 round-trip
console.log("\n[3] 同色 / 渐变 / 噪声 / 512 平滑 round-trip");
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
  // 512 平滑 round-trip
  {
    const px = genSmooth(512, 512);
    const file = photoToLzHuff2D(px, 512, 512);
    const { pixels } = lzHuff2DToPhoto(file);
    let ok = true;
    for (let i = 0; i < px.length; i++) {
      if (pixels[i].r !== px[i].r || pixels[i].g !== px[i].g || pixels[i].b !== px[i].b) { ok = false; break; }
    }
    check("512×512 平滑图无损", ok);
  }
}

// 4. 512×512 对比
console.log("\n[4] 512×512：Paeth 自适应 vs PNG + 方向分布");
{
  const W = 512, H = 512;
  const N = W * H;
  for (const [name, gen] of [["平滑图", genSmooth], ["细节噪声图", genDetail]]) {
    const px = gen(W, H);
    const file = photoToLzHuff2D(px, W, H);
    const insp = inspectLzHuff2D(file);
    const data = extractData(file);
    const bpp = packBits(data) / N;

    const buf = Buffer.alloc(N * 3);
    for (let i = 0; i < N; i++) {
      const p = px[i], prev = px[i - 1] ?? { r: 0, g: 0, b: 0 };
      const isRowStart = i % W === 0;
      buf[i * 3] = isRowStart ? p.r : (p.r - prev.r + 256) % 256;
      buf[i * 3 + 1] = isRowStart ? p.g : (p.g - prev.g + 256) % 256;
      buf[i * 3 + 2] = isRowStart ? p.b : (p.b - prev.b + 256) % 256;
    }
    const pngBpp = (zlib.deflateSync(buf).length * 8) / N;

    console.log(`  [${name}] Paeth自适应=${bpp.toFixed(2)} bit/px | PNG=${pngBpp.toFixed(2)} | 比值=${(bpp / pngBpp).toFixed(2)}×`);
    console.log(`    方向: ${insp.perChannel.map((c) => `${c.label}=${c.dir}`).join(" ")}`);
    check(`${name} Paeth ≤ PNG`, bpp <= pngBpp, `${bpp.toFixed(2)} vs ${pngBpp.toFixed(2)}`);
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
