/**
 * verify65：三进制压缩打包成 bit vs 二进制 DEFLATE（去掉文本开销的公平对比）
 *
 * 待办（discussion-log 第 42 场）：三进制 RLE 打包成 bit（去文本开销），实测 vs PNG。
 *
 * 为什么要打包：
 * - .tphoto / .tphoto-rle / .tphoto-huff 都是文本格式（1 trit = 1 字符 = 8 bit）
 * - 文本是"可读"的代价，不是三进制本体
 * - 用 tritCodec（1AIP P-A）把三态码流无损打包成 bit（每 trit ≈ 1.585 bit）
 *   → 得到"去掉文本开销"的真实体积，才能与 PNG 公平比
 *
 * 四条无损管线（同一张真实感照片 256×256）：
 *   二进制 A：原始 RGB → DEFLATE（PNG 无 filter）
 *   二进制 B：原始 RGB → Sub filter(mod 256) → DEFLATE（PNG 常见配置）
 *   三进制 C：整数差分 → 三叉 Huffman → 打包 bit
 *   三进制 D：整数差分 → 位平面 RLE → 打包 bit
 *
 * 补充：Huffman 平均码长 vs 理论三进制熵 → Huffman 效率
 */

import zlib from "node:zlib";
import { photoToHuff, huffToPhoto, inspectHuff } from "./dist/core/tritHuffman.js";
import { photoToRle, rleToPhoto, inspectRle } from "./dist/core/tritPhotoRLE.js";
import { tritsToBits } from "./dist/core/tritCodec.js";

// ---- 生成真实感照片 128×128（渐变 + 正弦 + 噪声，同 verify63 素材）----
const W = 128, H = 128;
const px = [];
for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
  const r = Math.max(0, Math.min(255, Math.floor(128 + 127 * Math.sin(x / 12) * Math.cos(y / 9))));
  const g = Math.max(0, Math.min(255, Math.floor((x / W) * 255)));
  const b = Math.max(0, Math.min(255, Math.floor(128 + 100 * Math.sin((x + y) / 7))));
  px.push({ r, g, b });
}
const N = W * H;

console.log(`== verify65 三进制打包 bit vs 二进制 DEFLATE（${W}×${H}=${N} 像素，全无损）==\n`);

// ---- 工具 ----
/** 字符流（T/0/1/2）→ Trit[]（-1/0/1）：T 或 2 → -1，1 → 1，0 → 0 */
function toTrits(stream) {
  return [...stream].map((ch) => (ch === "T" || ch === "t" || ch === "2" ? -1 : ch === "1" ? 1 : 0));
}
/** Trit[] → 打包 bit 数（分块打包避免超长 BigInt，块内无损） */
function packedBits(trits, chunk = 512) {
  let total = 0;
  for (let i = 0; i < trits.length; i += chunk) {
    total += tritsToBits(trits.slice(i, i + chunk)).length;
  }
  return total;
}
const KB = (n) => `${(n / 1024).toFixed(2)} KB`;

// ---- 二进制管线 ----
console.log("【二进制（PNG 核心 = DEFLATE）】");
// A. 无 filter
{
  const buf = Buffer.alloc(N * 3);
  px.forEach((p, i) => { buf[i * 3] = p.r; buf[i * 3 + 1] = p.g; buf[i * 3 + 2] = p.b; });
  const z = zlib.deflateSync(buf);
  console.log(`  A. 原始 RGB → DEFLATE（无 filter）: ${KB(z.length)} (${(z.length * 8 / N).toFixed(2)} bit/px)`);
}
// B. Sub filter (mod 256)
{
  const buf = Buffer.alloc(N * 3);
  for (let i = 0; i < N; i++) {
    const p = px[i], prev = px[i - 1] ?? { r: 0, g: 0, b: 0 };
    const isRowStart = i % W === 0;
    const r = isRowStart ? p.r : (p.r - prev.r + 256) % 256;
    const g = isRowStart ? p.g : (p.g - prev.g + 256) % 256;
    const b = isRowStart ? p.b : (p.b - prev.b + 256) % 256;
    buf[i * 3] = r; buf[i * 3 + 1] = g; buf[i * 3 + 2] = b;
  }
  const z = zlib.deflateSync(buf);
  console.log(`  B. 原始 RGB → Sub filter(mod256) → DEFLATE: ${KB(z.length)} (${(z.length * 8 / N).toFixed(2)} bit/px)`);
  globalThis.__binB = z.length;
}

// ---- 三进制管线 ----
console.log("\n【三进制（差分 + 熵编码，打包成 bit）】");
// C. Huffman
const huffFile = photoToHuff(px, W, H);
const huffInsp = inspectHuff(huffFile);
{
  // 数据流（码表之后）→ trit → 打包
  const lines = huffFile.split("\n");
  const cIndex = lines.findIndex((l) => l.trim().startsWith("C "));
  const cCount = Number(lines[cIndex].trim().slice(2));
  const stream = lines.slice(cIndex + 1 + cCount).join("").replace(/[^Tt01]/g, "");
  const bits = packedBits(toTrits(stream));
  console.log(`  C. 差分 → 三叉 Huffman: 码流 ${stream.length} trit → 打包 ${bits} bit = ${KB(Math.ceil(bits / 8))} (${(bits / N).toFixed(2)} bit/px)`);
  // Huffman 效率（重新统计差分值频率，与编码端同源）
  const freqs = new Map();
  {
    const diffs = [];
    for (let i = 0; i < N; i++) {
      if (i === 0) diffs.push(px[0].r, px[0].g, px[0].b);
      else diffs.push(px[i].r - px[i - 1].r, px[i].g - px[i - 1].g, px[i].b - px[i - 1].b);
    }
    for (const v of diffs) freqs.set(v, (freqs.get(v) ?? 0) + 1);
  }
  const totalSym = N * 3;
  let h3 = 0; // 三进制熵（trit/符号）
  for (const c of freqs.values()) { const p = c / totalSym; h3 -= p * Math.log(p) / Math.log(3); }
  const avgLen = stream.length / totalSym;
  console.log(`      Huffman 效率: 平均码长 ${avgLen.toFixed(3)} trit/符号 vs 理论熵 ${h3.toFixed(3)} trit/符号（${(avgLen / h3 * 100).toFixed(1)}%）`);
  const bitPerSym = bits / totalSym;
  const infoPerSym = h3 * Math.log2(3);
  console.log(`      打包后 ${bitPerSym.toFixed(3)} bit/符号 vs 信息量 ${infoPerSym.toFixed(3)} bit/符号（${(bitPerSym / infoPerSym * 100).toFixed(1)}%）`);
}
// D. RLE
const rleFile = photoToRle(px, W, H);
const rleInsp = inspectRle(rleFile);
{
  // RLE 数据流（R 行之后的 runs）→ trit → 打包
  const lines = rleFile.split("\n");
  const dataStart = lines.findIndex((l) => l.trim().startsWith("R "));
  const stream = lines.slice(dataStart).map((l) => l.replace(/^R \d+/, "")).join("").replace(/[^Tt012]/g, "");
  const bits = packedBits(toTrits(stream));
  console.log(`  D. 差分 → 位平面 RLE: run流 ${stream.length} trit → 打包 ${bits} bit = ${KB(Math.ceil(bits / 8))} (${(bits / N).toFixed(2)} bit/px)`);
}

// ---- 对比总表 ----
console.log("\n【对比总表（同一张 128×128 真实感照片）】");
const rawBits = N * 24;
console.log(`  原始 RGB 24bit:             ${KB(rawBits / 8)} (${(rawBits / N).toFixed(2)} bit/px)`);
console.log(`  二进制 DEFLATE(无filter):   ${KB(zlib.deflateSync(Buffer.from(px.flatMap((p) => [p.r, p.g, p.b]))).length)}`);
console.log(`  二进制 Sub filter+DEFLATE:  ${KB(globalThis.__binB)} (${(globalThis.__binB * 8 / N).toFixed(2)} bit/px)  ← PNG 常见配置`);
// 重算 C 的字节数供展示
{
  const lines = huffFile.split("\n");
  const cIndex = lines.findIndex((l) => l.trim().startsWith("C "));
  const cCount = Number(lines[cIndex].trim().slice(2));
  const stream = lines.slice(cIndex + 1 + cCount).join("").replace(/[^Tt01]/g, "");
  const bits = packedBits(toTrits(stream));
  const binB = globalThis.__binB;
  const ratio = Math.ceil(bits / 8) / binB;
  console.log(`  三进制 Huffman 打包:       ${KB(Math.ceil(bits / 8))} (${(bits / N).toFixed(2)} bit/px)  = ${(ratio * 100).toFixed(0)}% of 二进制`);
  console.log(`\n结论: 三进制 Huffman 打包体积 / 二进制(Sub+DEFLATE) = ${(ratio * 100).toFixed(0)}%`);
}
