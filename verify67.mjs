/**
 * verify67：LZ77 token 级三叉 Huffman（DEFLATE 两层完整结构）
 *
 * 验证：
 * 1. 基本 .tphoto-lzh round-trip 无损
 * 2. 三种图像（同色/渐变/噪声）+ 真实感照片 round-trip
 * 3. 压缩率：LZH 打包 vs LZ77-only 打包 vs PNG(Sub+DEFLATE)
 * 4. token 流三字段分别编码正确（类型位原样、值/距/长 Huffman 化）
 * 5. 错误处理
 */

import zlib from "node:zlib";
import {
  photoToLzHuff, lzHuffToPhoto, inspectLzHuff,
} from "./dist/core/tritLZHuff.js";
import { photoToLz, lzToPhoto, inspectLz } from "./dist/core/tritLZ.js";
import { tritsToBits } from "./dist/core/tritCodec.js";

let pass = 0, fail = 0;
function check(name, cond, detail = "") {
  if (cond) { pass++; console.log(`  ✅ ${name}${detail ? " " + detail : ""}`); }
  else { fail++; console.log(`  ❌ ${name}${detail ? " " + detail : ""}`); }
}

console.log("== LZ77 token 级三叉 Huffman（DEFLATE 两层完整结构）==");

/** 打包装 bit（trit 串 → 1AIP 打包） */
function packBits(stream) {
  const trits = [...stream].map((ch) => (ch === "T" || ch === "t" ? -1 : ch === "1" ? 1 : 0));
  let t = 0;
  for (let i = 0; i < trits.length; i += 512) t += tritsToBits(trits.slice(i, i + 512)).length;
  return t;
}

// 1. 基本 round-trip
console.log("\n[1] 基本 .tphoto-lzh round-trip");
{
  const px = [
    { r: 255, g: 0, b: 128 },
    { r: 100, g: 200, b: 50 },
    { r: 100, g: 200, b: 50 },
    { r: 0, g: 0, b: 255 },
  ];
  const file = photoToLzHuff(px, 2, 2);
  const lines = file.split("\n");
  check("魔数", lines[0] === "TPHOTO-LZH 1", lines[0]);
  check("W", lines[1] === "W 2", lines[1]);
  check("H", lines[2] === "H 2", lines[2]);
  const { pixels, meta } = lzHuffToPhoto(file);
  check("像素数", pixels.length === 4);
  check("像素0", pixels[0].r === 255 && pixels[0].g === 0 && pixels[0].b === 128, JSON.stringify(pixels[0]));
  check("像素1", pixels[1].r === 100 && pixels[1].g === 200 && pixels[1].b === 50);
  check("像素3", pixels[3].r === 0 && pixels[3].g === 0 && pixels[3].b === 255);
}

// 2. 三种图像 round-trip
console.log("\n[2] 同色 / 渐变 / 噪声 round-trip");
{
  // 同色
  {
    const px = [];
    for (let i = 0; i < 50 * 50; i++) px.push({ r: 200, g: 100, b: 50 });
    const file = photoToLzHuff(px, 50, 50);
    const { pixels } = lzHuffToPhoto(file);
    let ok = true;
    for (const p of pixels) if (p.r !== 200 || p.g !== 100 || p.b !== 50) { ok = false; break; }
    check("同色 2500 像素无损", ok);
    const insp = inspectLzHuff(file);
    const raw = 50 * 50 * 3;
    const tok = insp.perChannel[0].typeTrits + insp.perChannel[0].vTrits + insp.perChannel[0].dTrits + insp.perChannel[0].lTrits;
    check("同色压缩率 > 90%", tok < raw * 6 * 0.1, `数据 ${tok} trit`);
  }
  // 渐变
  {
    const W = 64, H = 48;
    const px = [];
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      px.push({ r: Math.floor(x / W * 255), g: Math.floor(y / H * 255), b: Math.floor((x + y) / (W + H) * 255) });
    }
    const file = photoToLzHuff(px, W, H);
    const { pixels } = lzHuffToPhoto(file);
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
    const file = photoToLzHuff(px, 32, 32);
    const { pixels } = lzHuffToPhoto(file);
    let ok = true;
    for (let i = 0; i < px.length; i++) {
      if (pixels[i].r !== px[i].r || pixels[i].g !== px[i].g || pixels[i].b !== px[i].b) { ok = false; break; }
    }
    check("噪声 1024 像素无损", ok);
  }
}

// 3. 真实感照片：round-trip + 打包 bit 对比
console.log("\n[3] 真实感照片 128×128：LZH 打包 vs LZ77 vs PNG");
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

  const file = photoToLzHuff(px, W, H);
  const insp = inspectLzHuff(file);
  const { pixels } = lzHuffToPhoto(file);
  let allOk = true;
  for (let i = 0; i < px.length; i++) {
    if (pixels[i].r !== px[i].r || pixels[i].g !== px[i].g || pixels[i].b !== px[i].b) { allOk = false; break; }
  }
  check("真实感照片 16384 像素无损", allOk);

  // LZH 数据流打包：数据行 = 纯 T/0/1 的行（类型流 + 三条编码流；码表/标记/头自动排除）
  const lines = file.split("\n");
  const segs = [[], [], []];
  let cur = -1;
  for (const l of lines) {
    const t = l.trim();
    const idx = t === "R" ? 0 : t === "G" ? 1 : t === "B" ? 2 : -1;
    if (idx >= 0) { cur = idx; continue; }
    if (cur >= 0 && /^[Tt01]+$/.test(t)) segs[cur].push(t);
  }
  const lzhStream = segs.map((s) => s.join("")).join("");
  const lzhBits = packBits(lzhStream);

  // LZ77-only 打包
  const lzFile = photoToLz(px, W, H);
  const lzLines = lzFile.split("\n");
  let lzToken = "";
  cur = -1;
  for (const l of lzLines) {
    const t = l.trim();
    const idx = t === "R" ? 0 : t === "G" ? 1 : t === "B" ? 2 : -1;
    if (idx >= 0) { cur = idx; continue; }
    if (cur >= 0 && /^[Tt01]+$/.test(t) && !/^[WH]\s+\d+$/.test(t)) lzToken += t;
  }
  const lzBits = packBits(lzToken);

  // PNG 核心
  const buf = Buffer.alloc(N * 3);
  for (let i = 0; i < N; i++) {
    const p = px[i], prev = px[i - 1] ?? { r: 0, g: 0, b: 0 };
    const isRowStart = i % W === 0;
    buf[i * 3] = isRowStart ? p.r : (p.r - prev.r + 256) % 256;
    buf[i * 3 + 1] = isRowStart ? p.g : (p.g - prev.g + 256) % 256;
    buf[i * 3 + 2] = isRowStart ? p.b : (p.b - prev.b + 256) % 256;
  }
  const pngBits = zlib.deflateSync(buf).length * 8;
  const pngBpp = pngBits / N;

  const lzhBpp = lzhBits / N;
  const lzBpp = lzBits / N;
  const KB = (n) => `${(n / 1024).toFixed(2)} KB`;

  // 码表体积（估算：sym 2 字节 + code 平均 2 字符）
  let tableBytes = 0;
  for (const ch of insp.perChannel) {
    tableBytes += (ch.vSym + ch.dSym + ch.lSym) * 4;
  }

  console.log(`    📊 真实感 ${W}×${H}:`);
  console.log(`      LZH 数据流: ${lzhBits} bit (${lzhBpp.toFixed(2)} bit/px) + 码表≈${KB(tableBytes)}`);
  for (const ch of insp.perChannel) {
    console.log(`        ${ch.label}: token=${ch.tokenCount} 匹配=${ch.matchCount} | 值码表${ch.vSym}(${ch.vTrits}t) 距码表${ch.dSym}(${ch.dTrits}t) 长码表${ch.lSym}(${ch.lTrits}t) 类型${ch.typeTrits}t`);
  }
  console.log(`      LZ77-only: ${lzBits} bit (${lzBpp.toFixed(2)} bit/px)`);
  console.log(`      PNG(Sub+DEFLATE): ${(pngBits / 8 / 1024).toFixed(2)} KB (${pngBpp.toFixed(2)} bit/px)`);

  check("LZH ≤ LZ77（熵编码应再压）", lzhBits <= lzBits, `${lzhBpp.toFixed(2)} vs ${lzBpp.toFixed(2)}`);
  check("LZH 压缩率 < 45% 原始", lzhBpp < 24 * 0.45, `${(lzhBpp / 24 * 100).toFixed(0)}%`);
  check("LZH ≤ PNG（两层完整应追平或反超）", lzhBpp <= pngBpp, `${lzhBpp.toFixed(2)} vs ${pngBpp.toFixed(2)}`);
  check("类型位数量 = token 数", insp.perChannel.every((c) => c.typeTrits === c.tokenCount));
}

// 4. 错误处理
console.log("\n[4] 错误处理");
{
  try { lzHuffToPhoto("随便"); check("非 lzh 报错", false); } catch { check("非 lzh 报错", true); }
  try { lzHuffToPhoto(""); check("空文件报错", false); } catch { check("空文件报错", true); }
  try { lzHuffToPhoto("TPHOTO-LZH 1\nW 2\nH 2\nR\nT 5\n0"); check("类型流不足报错", false); } catch { check("类型流不足报错", true); }
}

console.log(`\n结果: ${pass} 通过, ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
