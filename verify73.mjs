/**
 * verify73：LZ77 + 三态算术编码（自适应 Huffman/算术）
 *
 * 验证：
 * 1. 基本 .tphoto-lza round-trip
 * 2. 三种图像 + 512 平滑 round-trip
 * 3. 压缩率：LZA vs LZH（算术编码的收益）
 * 4. 自适应选择：大字段用算术、小字段用 Huffman
 * 5. 错误处理
 */

import zlib from "node:zlib";
import { photoToLza, lzaToPhoto, inspectLza } from "./dist/core/tritLZA.js";
import { photoToLzHuff, lzHuffToPhoto, inspectLzHuff } from "./dist/core/tritLZHuff.js";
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
    const idx = t === "R" ? 0 : t === "G" ? 1 : t === "B" ? 2 : -1;
    if (idx >= 0) { cur = idx; continue; }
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

console.log("== LZ77 + 三态算术编码（自适应 Huffman/算术）==");

// 1. 基本 round-trip
console.log("\n[1] 基本 .tphoto-lza round-trip");
{
  const px = [
    { r: 255, g: 0, b: 128 },
    { r: 100, g: 200, b: 50 },
    { r: 100, g: 200, b: 50 },
    { r: 0, g: 0, b: 255 },
  ];
  const file = photoToLza(px, 2, 2);
  const lines = file.split("\n");
  check("魔数", lines[0] === "TPHOTO-LZA 1", lines[0]);
  check("W", lines[1] === "W 2", lines[1]);
  check("H", lines[2] === "H 2", lines[2]);
  const { pixels, meta } = lzaToPhoto(file);
  check("像素数", pixels.length === 4);
  check("像素0", pixels[0].r === 255 && pixels[0].g === 0 && pixels[0].b === 128, JSON.stringify(pixels[0]));
  check("像素1", pixels[1].r === 100 && pixels[1].g === 200 && pixels[1].b === 50);
  check("像素3", pixels[3].r === 0 && pixels[3].g === 0 && pixels[3].b === 255);
}

// 2. 三种图像 + 512 平滑 round-trip
console.log("\n[2] 同色 / 渐变 / 噪声 / 512 平滑 round-trip");
{
  {
    const px = [];
    for (let i = 0; i < 50 * 50; i++) px.push({ r: 200, g: 100, b: 50 });
    const file = photoToLza(px, 50, 50);
    const { pixels } = lzaToPhoto(file);
    let ok = true;
    for (const p of pixels) if (p.r !== 200 || p.g !== 100 || p.b !== 50) { ok = false; break; }
    check("同色 2500 像素无损", ok);
  }
  {
    const W = 64, H = 48;
    const px = [];
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      px.push({ r: Math.floor(x / W * 255), g: Math.floor(y / H * 255), b: Math.floor((x + y) / (W + H) * 255) });
    }
    const file = photoToLza(px, W, H);
    const { pixels } = lzaToPhoto(file);
    let ok = true;
    for (let i = 0; i < px.length; i++) {
      if (pixels[i].r !== px[i].r || pixels[i].g !== px[i].g || pixels[i].b !== px[i].b) { ok = false; break; }
    }
    check("渐变 3072 像素无损", ok);
  }
  {
    const px = [];
    for (let i = 0; i < 32 * 32; i++) px.push({ r: (i * 7) % 256, g: (i * 13) % 256, b: (i * 31) % 256 });
    const file = photoToLza(px, 32, 32);
    const { pixels } = lzaToPhoto(file);
    let ok = true;
    for (let i = 0; i < px.length; i++) {
      if (pixels[i].r !== px[i].r || pixels[i].g !== px[i].g || pixels[i].b !== px[i].b) { ok = false; break; }
    }
    check("噪声 1024 像素无损", ok);
  }
  {
    const px = genSmooth(512, 512);
    const file = photoToLza(px, 512, 512);
    const { pixels } = lzaToPhoto(file);
    let ok = true;
    for (let i = 0; i < px.length; i++) {
      if (pixels[i].r !== px[i].r || pixels[i].g !== px[i].g || pixels[i].b !== px[i].b) { ok = false; break; }
    }
    check("512×512 平滑图无损", ok);
  }
}

// 3. 压缩率：LZA vs LZH
console.log("\n[3] 压缩率：LZA vs LZH vs PNG（128×128 真实感）");
{
  const W = 128, H = 128;
  const px = [];
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const r = Math.max(0, Math.min(255, Math.floor(128 + 127 * Math.sin(x / 12) * Math.cos(y / 9))));
    const g = Math.max(0, Math.min(255, Math.floor((x / W) * 255)));
    const b = Math.max(0, Math.min(255, Math.floor(128 + 100 * Math.sin((x + y) / 7))));
    px.push({ r, g, b });
  }
  const N = W * H;

  const lzaFile = photoToLza(px, W, H);
  const lzaData = extractData(lzaFile);
  const lzaBits = packBits(lzaData);
  const lzaBpp = lzaBits / N;

  const lzhFile = photoToLzHuff(px, W, H);
  const lzhData = extractData(lzhFile);
  const lzhBits = packBits(lzhData);
  const lzhBpp = lzhBits / N;

  const buf = Buffer.alloc(N * 3);
  for (let i = 0; i < N; i++) {
    const p = px[i], prev = px[i - 1] ?? { r: 0, g: 0, b: 0 };
    const isRowStart = i % W === 0;
    buf[i * 3] = isRowStart ? p.r : (p.r - prev.r + 256) % 256;
    buf[i * 3 + 1] = isRowStart ? p.g : (p.g - prev.g + 256) % 256;
    buf[i * 3 + 2] = isRowStart ? p.b : (p.b - prev.b + 256) % 256;
  }
  const pngBpp = (zlib.deflateSync(buf).length * 8) / N;

  console.log(`    LZA: ${lzaBpp.toFixed(2)} bit/px (${KB(lzaBits / 8)})`);
  console.log(`    LZH: ${lzhBpp.toFixed(2)} bit/px (${KB(lzhBits / 8)})`);
  console.log(`    PNG: ${pngBpp.toFixed(2)} bit/px (${KB(zlib.deflateSync(buf).length)})`);
  check("LZA round-trip 无损（真实感）", JSON.stringify(lzaToPhoto(lzaFile).pixels) === JSON.stringify(px));
  check("LZA ≤ LZH（算术编码收益）", lzaBpp <= lzhBpp, `${lzaBpp.toFixed(2)} vs ${lzhBpp.toFixed(2)}`);
  check("LZA ≤ PNG（仍反超）", lzaBpp <= pngBpp, `${lzaBpp.toFixed(2)} vs ${pngBpp.toFixed(2)}`);
}

// 4. 自适应选择验证
console.log("\n[4] 自适应选择（大字段算术 / 小字段 Huffman）");
{
  const W = 128, H = 128;
  const px = [];
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const r = Math.max(0, Math.min(255, Math.floor(128 + 127 * Math.sin(x / 12) * Math.cos(y / 9))));
    const g = Math.max(0, Math.min(255, Math.floor((x / W) * 255)));
    const b = Math.max(0, Math.min(255, Math.floor(128 + 100 * Math.sin((x + y) / 7))));
    px.push({ r, g, b });
  }
  const file = photoToLza(px, W, H);
  const insp = inspectLza(file);
  for (const ch of insp.perChannel) {
    console.log(`    ${ch.label}: token=${ch.tokenCount} 类型=${ch.typeTrits} | ${ch.fields.map((f) => `${f.label}=${f.method}(${f.dataTrits}t)`).join(" ")} | 总=${ch.totalTrits}`);
  }
  // 大字段（值，>500 符号）应至少有一个用算术
  const anyArith = insp.perChannel.some((ch) => ch.fields.some((f) => f.method === "A"));
  check("至少一个字段自适应选了算术", anyArith);
  // 小字段（C1 值，7 个）应选 Huffman
  const c1 = insp.perChannel[1];
  check("小字段（C1 值 7 个）选 Huffman", c1.fields[0].method === "H" || c1.fields[0].symCount === 0, `${c1.fields[0].method} sym=${c1.fields[0].symCount}`);
}

// 5. 错误处理
console.log("\n[5] 错误处理");
{
  try { lzaToPhoto("随便"); check("非 lza 报错", false); } catch { check("非 lza 报错", true); }
  try { lzaToPhoto(""); check("空文件报错", false); } catch { check("空文件报错", true); }
}

console.log(`\n结果: ${pass} 通过, ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
