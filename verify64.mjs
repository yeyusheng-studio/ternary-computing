/**
 * verify64：三叉 Huffman 变长编码（纯三进制）
 *
 * 验证：
 * 1. 三叉树构建正确：高频符号码长最短；三态码字符 ⊆ {T,0,1}
 * 2. 符号级 round-trip：build → encode → decode 无损
 * 3. 照片级 round-trip：像素 → .tphoto-huff → 像素 无损
 * 4. 文件头正确（魔数/版本/W/H/C）
 * 5. 压缩率对比：Huffman vs 位平面RLE vs 原始 18 trit/px
 * 6. 单符号边界 / 错误处理
 */

import {
  photoToHuff, huffToPhoto, inspectHuff,
  buildHuffmanTree, huffCodes, huffEncode, huffDecode,
} from "./dist/core/tritHuffman.js";
import { photoToRle, rleToPhoto, inspectRle } from "./dist/core/tritPhotoRLE.js";

let pass = 0, fail = 0;
function check(name, cond, detail = "") {
  if (cond) { pass++; console.log(`  ✅ ${name}${detail ? " " + detail : ""}`); }
  else { fail++; console.log(`  ❌ ${name}${detail ? " " + detail : ""}`); }
}

console.log("== 三叉 Huffman 变长编码（纯三进制）==");

// 1. 三叉树与码表
console.log("\n[1] 三叉树构建（高频→短码，码字 ∈ {T,0,1}）");
{
  const freqs = new Map([[0, 1000], [1, 300], [-1, 300], [2, 100], [5, 50]]);
  const tree = buildHuffmanTree(freqs);
  const codes = huffCodes(tree);
  // 最高频符号 0 → 最短码（应为 1 trit）
  const zeroCode = codes.get(0);
  check("最高频 0 码长 = 1", zeroCode !== undefined && zeroCode.length === 1, `0→${zeroCode}`);
  const maxLen = Math.max(...[...codes.values()].map((c) => c.length));
  check("其他符号码长 ≥ 1", [...codes.entries()].filter(([s]) => s !== 0).every(([, c]) => c.length >= 1), `max=${maxLen}`);
  // 码字符全在 T/0/1
  const allChars = [...codes.values()].join("");
  check("码字符 ⊆ {T,0,1}", /^[T01]*$/.test(allChars), allChars);
  // 前缀性：没有任何码是另一个码的前缀（唯一可解码）
  const sorted = [...codes.values()].sort((a, b) => a.length - b.length);
  let prefixFree = true;
  for (let i = 0; i < sorted.length; i++) {
    for (let j = 0; j < i; j++) {
      if (sorted[i].startsWith(sorted[j])) { prefixFree = false; break; }
    }
  }
  check("前缀码（唯一可解码）", prefixFree);
  // 符号级 round-trip
  const vals = [0, 1, -1, 2, 5, 0, 0, 0, 1, -1, 5, 2, 0];
  const stream = huffEncode(vals, codes);
  const back = huffDecode(stream, codes, vals.length);
  check("符号级 round-trip", JSON.stringify(back) === JSON.stringify(vals));
}

// 2. 基本照片 round-trip
console.log("\n[2] 像素 → .tphoto-huff → 像素");
{
  const px = [
    { r: 255, g: 0, b: 128 },
    { r: 100, g: 200, b: 50 },
    { r: 100, g: 200, b: 50 },
    { r: 0, g: 0, b: 255 },
  ];
  const file = photoToHuff(px, 2, 2);
  const lines = file.split("\n");
  check("魔数", lines[0] === "TPHOTO-HUFF 1", lines[0]);
  check("W", lines[1] === "W 2", lines[1]);
  check("H", lines[2] === "H 2", lines[2]);
  const { pixels, meta } = huffToPhoto(file);
  check("像素数", pixels.length === 4);
  check("像素0", pixels[0].r === 255 && pixels[0].g === 0 && pixels[0].b === 128, JSON.stringify(pixels[0]));
  check("像素1", pixels[1].r === 100 && pixels[1].g === 200 && pixels[1].b === 50);
  check("像素3", pixels[3].r === 0 && pixels[3].g === 0 && pixels[3].b === 255);
}

// 3. 大片同色（最高可压缩场景）
console.log("\n[3] 大片同色（差分后全是 0，应极短）");
{
  const px = [];
  for (let i = 0; i < 50 * 50; i++) px.push({ r: 200, g: 100, b: 50 });
  const file = photoToHuff(px, 50, 50);
  const insp = inspectHuff(file);
  const raw = 50 * 50 * 18;
  check("码表只有 4 个符号（0 + 首像素RGB）", insp.symCount === 4, `symCount=${insp.symCount}`);
  check("压缩率 > 80%（每符号最少 1 trit，3/18=16.7% 已是理论下限）", insp.streamTrits < raw * 0.2, `${insp.streamTrits} trit vs ${raw}`);
  check("平均码长 ≈ 1 trit/符号", insp.avgCodeLen <= 1.1, insp.avgCodeLen.toFixed(3));
  const { pixels } = huffToPhoto(file);
  let allOk = true;
  for (const p of pixels) if (p.r !== 200 || p.g !== 100 || p.b !== 50) { allOk = false; break; }
  check("全像素无损", allOk);
}

// 4. 渐变区 round-trip（照片典型）
console.log("\n[4] 渐变区 round-trip（照片典型）");
{
  const W = 64, H = 48;
  const px = [];
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    px.push({ r: Math.floor(x / W * 255), g: Math.floor(y / H * 255), b: Math.floor((x + y) / (W + H) * 255) });
  }
  const file = photoToHuff(px, W, H);
  const insp = inspectHuff(file);
  const { pixels } = huffToPhoto(file);
  let allOk = true;
  for (let i = 0; i < px.length; i++) {
    if (pixels[i].r !== px[i].r || pixels[i].g !== px[i].g || pixels[i].b !== px[i].b) { allOk = false; break; }
  }
  check("渐变 3072 像素无损", allOk);
  const raw = W * H * 18;
  const rleFile = photoToRle(px, W, H);
  const rleInsp = inspectRle(rleFile);
  console.log(`    📊 渐变: Huffman=${insp.streamTrits} trit (${(insp.streamTrits/raw*100).toFixed(0)}%) vs RLE=${rleInsp.rleChars} ch (${(rleInsp.rleChars/raw*100).toFixed(0)}%)`);
  check("Huffman ≤ RLE（熵编码应优于定长游程）", insp.streamTrits <= rleInsp.rleChars, `${insp.streamTrits} vs ${rleInsp.rleChars}`);
}

// 5. 噪声区（最不利：随机像素）
console.log("\n[5] 噪声区（最不利：随机像素）");
{
  const px = [];
  for (let i = 0; i < 32 * 32; i++) px.push({ r: (i * 7) % 256, g: (i * 13) % 256, b: (i * 31) % 256 });
  const file = photoToHuff(px, 32, 32);
  const insp = inspectHuff(file);
  const { pixels } = huffToPhoto(file);
  let allOk = true;
  for (let i = 0; i < px.length; i++) {
    if (pixels[i].r !== px[i].r || pixels[i].g !== px[i].g || pixels[i].b !== px[i].b) { allOk = false; break; }
  }
  check("噪声 1024 像素无损", allOk);
  const raw = 32 * 32 * 18;
  console.log(`    📊 噪声: Huffman=${insp.streamTrits} trit (${(insp.streamTrits/raw*100).toFixed(0)}%) raw=${raw}`);
  check("Huffman 有界（熵编码最坏不严重膨胀）", insp.streamTrits <= raw * 1.2, insp.streamTrits);
}

// 6. 模拟真实照片（渐变+正弦+噪声，同 verify63 素材）
console.log("\n[6] 真实感照片 128×128（verify63 同款素材）");
{
  const W = 128, H = 128;
  const px = [];
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const r = Math.max(0, Math.min(255, Math.floor(128 + 127 * Math.sin(x / 12) * Math.cos(y / 9))));
    const g = Math.max(0, Math.min(255, Math.floor((x / W) * 255)));
    const b = Math.max(0, Math.min(255, Math.floor(128 + 100 * Math.sin((x + y) / 7))));
    px.push({ r, g, b });
  }
  const huffFile = photoToHuff(px, W, H);
  const huffInsp = inspectHuff(huffFile);
  const { pixels } = huffToPhoto(huffFile);
  let allOk = true;
  for (let i = 0; i < px.length; i++) {
    if (pixels[i].r !== px[i].r || pixels[i].g !== px[i].g || pixels[i].b !== px[i].b) { allOk = false; break; }
  }
  check("真实感照片 16384 像素无损", allOk);
  const raw = W * H * 18;
  const rleInsp = inspectRle(photoToRle(px, W, H));
  console.log(`    📊 真实感: Huffman=${huffInsp.streamTrits} trit (${(huffInsp.streamTrits/raw*100).toFixed(0)}%) | RLE=${rleInsp.rleChars} ch (${(rleInsp.rleChars/raw*100).toFixed(0)}%) | raw=${raw}`);
  check("Huffman ≤ RLE", huffInsp.streamTrits <= rleInsp.rleChars, `${huffInsp.streamTrits} vs ${rleInsp.rleChars}`);
  check("Huffman 压缩率 < 60%", huffInsp.streamTrits < raw * 0.6, `${(huffInsp.streamTrits/raw*100).toFixed(0)}%`);
  // 最高频符号码长检查（差分值中频率最高者应得最短码=1）
  const diffs = [];
  for (let i = 0; i < px.length; i++) {
    if (i === 0) diffs.push(px[0].r, px[0].g, px[0].b);
    else diffs.push(px[i].r - px[i - 1].r, px[i].g - px[i - 1].g, px[i].b - px[i - 1].b);
  }
  const freq = new Map();
  for (const v of diffs) freq.set(v, (freq.get(v) ?? 0) + 1);
  const maxSym = [...freq.entries()].sort((a, b) => b[1] - a[1])[0][0];
  const cLine = huffFile.split("\n").find((l) => l.trim().startsWith("C "));
  const cCount = Number(cLine.trim().slice(2));
  const lines = huffFile.split("\n");
  const cIndex = lines.findIndex((l) => l.trim().startsWith("C "));
  const maxEntry = lines.slice(cIndex + 1, cIndex + 1 + cCount).find((l) => Number(l.trim().split(/\s+/)[0]) === maxSym);
  check(`最高频符号 ${maxSym} 码长为 1（短码给高频）`, maxEntry !== undefined && maxEntry.trim().split(/\s+/)[1].length === 1, maxEntry?.trim());
}

// 7. 单符号边界 + 错误处理
console.log("\n[7] 单符号边界 + 错误处理");
{
  const px = [];
  for (let i = 0; i < 10; i++) px.push({ r: 128, g: 128, b: 128 }); // 全中灰：差分后 27 个 0 + 首像素 3 个 128
  const file = photoToHuff(px, 5, 2);
  const insp = inspectHuff(file);
  check("码表 2 项 {0, 128}", insp.symCount === 2, `symCount=${insp.symCount}`);
  const { pixels } = huffToPhoto(file);
  let allOk = true;
  for (const p of pixels) if (p.r !== 128 || p.g !== 128 || p.b !== 128) { allOk = false; break; }
  check("单符号 round-trip 无损", allOk);

  try { huffToPhoto("随便"); check("非 huff 报错", false); } catch { check("非 huff 报错", true); }
  try { huffToPhoto(""); check("空文件报错", false); } catch { check("空文件报错", true); }
  try { huffDecode("T", new Map([[0, "00"]]), 1); check("码流不足报错", false); } catch { check("码流不足报错", true); }
}

console.log(`\n结果: ${pass} 通过, ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
