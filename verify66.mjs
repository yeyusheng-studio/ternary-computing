/**
 * verify66：三进制 LZ77（符号级滑动窗口字典压缩，DEFLATE 重复检测层的等价物）
 *
 * v2 说明：v1 trit 级匹配对照片膨胀（真实感 30.25 bit/px）。修正为符号级
 * （差分值）匹配——对应 DEFLATE 按字节匹配，照片差分后大量连续 0 → 长匹配。
 *
 * 验证：
 * 1. 平衡三进制整数编码 round-trip（含负值）
 * 2. 差分值数组 → token 流 → 数组 round-trip
 * 3. 像素 → .tphoto-lz → 像素 round-trip 无损
 * 4. 重叠匹配（大片同色：dist < len 超长匹配）
 * 5. 压缩率对比：LZ77 打包 vs Huffman-only 打包 vs PNG(Sub+DEFLATE)
 * 6. 错误处理
 */

import zlib from "node:zlib";
import {
  photoToLz, lzToPhoto, inspectLz,
  toBalTrits, fromBalTrits, lzCompressSymbols, lzDecompressSymbols,
} from "./dist/core/tritLZ.js";
import { photoToHuff, inspectHuff } from "./dist/core/tritHuffman.js";
import { tritsToBits } from "./dist/core/tritCodec.js";

let pass = 0, fail = 0;
function check(name, cond, detail = "") {
  if (cond) { pass++; console.log(`  ✅ ${name}${detail ? " " + detail : ""}`); }
  else { fail++; console.log(`  ❌ ${name}${detail ? " " + detail : ""}`); }
}

console.log("== 三进制 LZ77（符号级滑动窗口字典压缩）==");

// 1. 平衡三进制编码
console.log("\n[1] 平衡三进制整数编码 round-trip");
{
  const cases = [-364, -255, -128, -1, 0, 1, 64, 127, 255, 364];
  for (const v of cases) {
    const s = toBalTrits(v, 6);
    const back = fromBalTrits(s);
    check(`值 ${v} → ${s} → ${back}`, back === v, s);
  }
  check("7 trit 容 127", fromBalTrits(toBalTrits(127, 7)) === 127);
  check("6 trit 容 364", fromBalTrits(toBalTrits(364, 6)) === 364);
}

// 2. 符号数组 round-trip
console.log("\n[2] 差分值数组 → token 流 → 数组");
{
  const diffs = [0, 1, -1, 0, 0, 0, 0, 0, 0, 0, 0, 5, 3, 0, 0, 0, 0, 2, -3, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7];
  const tokens = lzCompressSymbols(diffs);
  const back = lzDecompressSymbols(tokens, diffs.length);
  check("round-trip 无损", JSON.stringify(back) === JSON.stringify(diffs), `tokens=${tokens.length}`);
}

// 3. 基本照片 round-trip
console.log("\n[3] 像素 → .tphoto-lz → 像素");
{
  const px = [
    { r: 255, g: 0, b: 128 },
    { r: 100, g: 200, b: 50 },
    { r: 100, g: 200, b: 50 },
    { r: 0, g: 0, b: 255 },
  ];
  const file = photoToLz(px, 2, 2);
  const lines = file.split("\n");
  check("魔数", lines[0] === "TPHOTO-LZ 1", lines[0]);
  check("W", lines[1] === "W 2", lines[1]);
  check("H", lines[2] === "H 2", lines[2]);
  const { pixels, meta } = lzToPhoto(file);
  check("像素数", pixels.length === 4);
  check("像素0", pixels[0].r === 255 && pixels[0].g === 0 && pixels[0].b === 128, JSON.stringify(pixels[0]));
  check("像素1", pixels[1].r === 100 && pixels[1].g === 200 && pixels[1].b === 50);
  check("像素3", pixels[3].r === 0 && pixels[3].g === 0 && pixels[3].b === 255);
}

// 4. 重叠匹配（大片同色）
console.log("\n[4] 重叠匹配（大片同色，dist < len）");
{
  const px = [];
  for (let i = 0; i < 50 * 50; i++) px.push({ r: 200, g: 100, b: 50 });
  const file = photoToLz(px, 50, 50);
  const insp = inspectLz(file);
  const raw = 50 * 50 * 3; // 符号数
  check("token 极少（压缩率 > 95%）", insp.tokenTrits < raw * 14 * 0.05, `${insp.tokenTrits} vs ${raw} 符号`);
  check("平均匹配长度 > 50", insp.avgMatchLen > 50, insp.avgMatchLen.toFixed(1));
  const { pixels } = lzToPhoto(file);
  let allOk = true;
  for (const p of pixels) if (p.r !== 200 || p.g !== 100 || p.b !== 50) { allOk = false; break; }
  check("全像素无损", allOk);
}

// 5. 渐变区 round-trip
console.log("\n[5] 渐变区 round-trip（照片典型）");
{
  const W = 64, H = 48;
  const px = [];
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    px.push({ r: Math.floor(x / W * 255), g: Math.floor(y / H * 255), b: Math.floor((x + y) / (W + H) * 255) });
  }
  const file = photoToLz(px, W, H);
  const insp = inspectLz(file);
  const { pixels } = lzToPhoto(file);
  let allOk = true;
  for (let i = 0; i < px.length; i++) {
    if (pixels[i].r !== px[i].r || pixels[i].g !== px[i].g || pixels[i].b !== px[i].b) { allOk = false; break; }
  }
  check("渐变 3072 像素无损", allOk);
  const raw = W * H * 3;
  console.log(`    📊 渐变: token=${insp.tokenTrits} trit (${(insp.tokenTrits / (raw * 6) * 100).toFixed(0)}% of 6trit/符号) 匹配=${insp.matchCount} 平均${insp.avgMatchLen.toFixed(1)}`);
}

// 6. 噪声区 round-trip（最不利）
console.log("\n[6] 噪声区（最不利：随机像素）");
{
  const px = [];
  for (let i = 0; i < 32 * 32; i++) px.push({ r: (i * 7) % 256, g: (i * 13) % 256, b: (i * 31) % 256 });
  const file = photoToLz(px, 32, 32);
  const insp = inspectLz(file);
  const { pixels } = lzToPhoto(file);
  let allOk = true;
  for (let i = 0; i < px.length; i++) {
    if (pixels[i].r !== px[i].r || pixels[i].g !== px[i].g || pixels[i].b !== px[i].b) { allOk = false; break; }
  }
  check("噪声 1024 像素无损", allOk);
  const raw = 32 * 32 * 3;
  console.log(`    📊 噪声: token=${insp.tokenTrits} trit (${(insp.tokenTrits / (raw * 6) * 100).toFixed(0)}%)`);
  check("噪声不严重膨胀", insp.tokenTrits <= raw * 6 * 1.5, insp.tokenTrits);
}

// 7. 真实感照片：round-trip + 打包 bit vs PNG vs Huffman
console.log("\n[7] 真实感照片 128×128：LZ77 打包 vs PNG vs Huffman");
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

  const file = photoToLz(px, W, H);
  const insp = inspectLz(file);
  const { pixels } = lzToPhoto(file);
  let allOk = true;
  for (let i = 0; i < px.length; i++) {
    if (pixels[i].r !== px[i].r || pixels[i].g !== px[i].g || pixels[i].b !== px[i].b) { allOk = false; break; }
  }
  check("真实感照片 16384 像素无损", allOk);

  // 打包 bit：解析三通道 token 流（跳过 R/G/B 标记行）后拼接打包
  const lines = file.split("\n");
  let tokenStream = "";
  let cur = -1;
  for (const l of lines) {
    const t = l.trim();
    if (t === "R" || t === "G" || t === "B") { cur = t; continue; }
    if (!cur) continue;
    if (/^[WH]\s+\d+$/.test(t) || t === "TPHOTO-LZ 1") continue;
    tokenStream += t.replace(/[^Tt01]/g, "");
  }
  const trits = [...tokenStream].map((ch) => (ch === "T" || ch === "t" ? -1 : ch === "1" ? 1 : 0));
  let totalBits = 0;
  for (let i = 0; i < trits.length; i += 512) totalBits += tritsToBits(trits.slice(i, i + 512)).length;
  const lzBitsPerPx = totalBits / N;

  // Huffman-only 基线
  const huffFile = photoToHuff(px, W, H);
  const huffInsp = inspectHuff(huffFile);
  const huffLines = huffFile.split("\n");
  const hIndex = huffLines.findIndex((l) => l.trim().startsWith("C "));
  const hCount = Number(huffLines[hIndex].trim().slice(2));
  const hStream = huffLines.slice(hIndex + 1 + hCount).join("").replace(/[^Tt01]/g, "");
  const hTrits = [...hStream].map((ch) => (ch === "T" || ch === "t" ? -1 : ch === "1" ? 1 : 0));
  let hBits = 0;
  for (let i = 0; i < hTrits.length; i += 512) hBits += tritsToBits(hTrits.slice(i, i + 512)).length;
  const huffBitsPerPx = hBits / N;

  // PNG 核心（Sub filter + DEFLATE）
  const buf = Buffer.alloc(N * 3);
  for (let i = 0; i < N; i++) {
    const p = px[i], prev = px[i - 1] ?? { r: 0, g: 0, b: 0 };
    const isRowStart = i % W === 0;
    buf[i * 3] = isRowStart ? p.r : (p.r - prev.r + 256) % 256;
    buf[i * 3 + 1] = isRowStart ? p.g : (p.g - prev.g + 256) % 256;
    buf[i * 3 + 2] = isRowStart ? p.b : (p.b - prev.b + 256) % 256;
  }
  const pngBitsPerPx = (zlib.deflateSync(buf).length * 8) / N;

  const KB = (n) => `${(n / 1024).toFixed(2)} KB`;
  console.log(`    📊 真实感 ${W}×${H}:`);
  console.log(`      LZ77 token=${insp.tokenTrits} trit（匹配=${insp.matchCount} 平均${insp.avgMatchLen.toFixed(1)}）→ 打包 ${KB(totalBits / 8)} (${lzBitsPerPx.toFixed(2)} bit/px)`);
  console.log(`      Huffman-only: ${KB(hBits / 8)} (${huffBitsPerPx.toFixed(2)} bit/px)`);
  console.log(`      PNG(Sub+DEFLATE): ${KB(zlib.deflateSync(buf).length)} (${pngBitsPerPx.toFixed(2)} bit/px)`);
  check("LZ77 ≤ Huffman-only（字典层应进一步压缩）", lzBitsPerPx <= huffBitsPerPx, `${lzBitsPerPx.toFixed(2)} vs ${huffBitsPerPx.toFixed(2)}`);
  check("LZ77 压缩率 < 60% 原始", lzBitsPerPx < 24 * 0.6, `${(lzBitsPerPx / 24 * 100).toFixed(0)}%`);
  check("LZ77 接近 PNG（<2×）", lzBitsPerPx < pngBitsPerPx * 2, `${(lzBitsPerPx / pngBitsPerPx).toFixed(2)}×`);
}

// 8. 错误处理
console.log("\n[8] 错误处理");
{
  try { lzToPhoto("随便"); check("非 lz 报错", false); } catch { check("非 lz 报错", true); }
  try { lzToPhoto(""); check("空文件报错", false); } catch { check("空文件报错", true); }
  try { lzDecompressSymbols("1", 10); check("token 截断报错", false); } catch { check("token 截断报错", true); }
  try { lzDecompressSymbols("1" + toBalTrits(1000, 8) + toBalTrits(0, 6), 10); check("距离超界报错", false); } catch { check("距离超界报错", true); }
}

console.log(`\n结果: ${pass} 通过, ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
