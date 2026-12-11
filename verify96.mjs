/**
 * verify96：真实照片无损追平 PNG —— 纯预测自适应 + 算术编码（无 LZ77）
 *
 * 待办（discussion-log 第 72/73 场）：真实照片无损追近 PNG。
 *
 * 背景：verify92/94 证伪行级方向、verify95 修复窗口后，真实照片仍落后 ~1.25×——
 * 差距全在 LZ77 token 结构开销。第 73 场探针证实：
 *   纯预测自适应+算术(无 LZ77): 512 真实照片 0.992× ≈ PNG
 *   LZA(Sub+LZ77+算术):         512 真实照片 1.255×
 * 即 token 化在无重复纹理的真实照片是纯浪费，跳过 LZ77 直接对逐行最优预测残差
 * 做每通道算术编码即可追平 PNG。
 *
 * 验证：
 * 1. 真实照片 512/1024 round-trip 无损（.tphoto-arith）
 * 2. 纯预测自适应+算术 vs LZA vs LZH vs PNG 全表（512 口径，公平）
 * 3. 真实照片 512 追平 PNG（比值 ≤ 1.01）
 * 4. 方向流开销 + 每通道符号/频率统计
 */
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { PNG } from "pngjs";
import { photoToLza } from "./dist/core/tritLZA.js";
import { photoToLzHuff } from "./dist/core/tritLZHuff.js";
import { photoToPhotoArith, photoArithToPhoto } from "./dist/core/tritPhotoArith.js";
import { tritsToBits } from "./dist/core/tritCodec.js";

let pass = 0, fail = 0;
function check(name, cond, detail = "") {
  if (cond) { pass++; console.log(`  ✅ ${name}${detail ? " " + detail : ""}`); }
  else { fail++; console.log(`  ❌ ${name}${detail ? " " + detail : ""}`); }
}

const photoPath = path.resolve("assets", "A_colorful_photograph_of_a_tro_2026-08-11T13-38-21.png");
const png = PNG.sync.read(fs.readFileSync(photoPath));

function cropCenter(S) {
  const W = S, H = S;
  const offX = Math.floor((png.width - S) / 2), offY = Math.floor((png.height - S) / 2);
  const px = [];
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = ((offY + y) * png.width + (offX + x)) * 4;
    px.push({ r: png.data[i], g: png.data[i + 1], b: png.data[i + 2] });
  }
  return { px, W, H };
}

function packBits(stream) {
  const trits = [...stream].map((c) => (c === "T" || c === "t" ? -1 : c === "1" ? 1 : 0));
  let t = 0;
  for (let i = 0; i < trits.length; i += 2048) t += tritsToBits(trits.slice(i, i + 2048)).length;
  return t;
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
/** 提取纯 T/0/1 数据流（不含码表/频率/方向流） */
function extractStream(file) {
  let out = "";
  for (const l of file.split("\n")) {
    const t = l.trim();
    if (/^[Tt01]+$/.test(t)) out += t;
  }
  return out;
}
/** 提取方向流（通道标记行里的 T/0/1） */
function extractDirs(file) {
  let d = "";
  for (const l of file.split("\n")) {
    const m = l.trim().match(/^[RGB]\s+(.+)$/i);
    if (m && /^[Tt01]+$/.test(m[1])) d += m[1];
  }
  return d;
}

console.log("== 真实照片无损追平 PNG（纯预测自适应+算术，无 LZ77）==");

// [1] round-trip 无损（512/1024）
console.log("\n[1] 真实照片 512/1024 round-trip 无损");
{
  for (const S of [512, 1024]) {
    const { px, W, H } = cropCenter(S);
    const file = photoToPhotoArith(px, W, H);
    const { pixels } = photoArithToPhoto(file);
    let ok = true;
    for (let i = 0; i < px.length; i++) {
      if (pixels[i].r !== px[i].r || pixels[i].g !== px[i].g || pixels[i].b !== px[i].b) { ok = false; break; }
    }
    check(`真实照片 ${W}×${H} .tphoto-arith round-trip 无损`, ok);
  }
}

// [2] 全表对比（512 公平口径；1024 只算纯预测自适应，LZA/LZH 1024 性能瓶颈跳过）
console.log("\n[2] 真实照片 512 全表：纯预测自适应 vs LZA vs LZH vs PNG");
{
  const { px, W, H } = cropCenter(512);
  const N = W * H;
  const pngBpp = pngBaseline(px, W, H);
  const t0 = Date.now();
  const arithFile = photoToPhotoArith(px, W, H);
  const arithMs = Date.now() - t0;
  const arithData = packBits(extractStream(arithFile));
  const arithDirs = packBits(extractDirs(arithFile));
  const arithBpp = arithData / N;
  const arithBppTotal = (arithData + arithDirs) / N;

  // LZA：精确提取数据流（types + 字段 data，不含码表）
  const lzaFile = photoToLza(px, W, H);
  const lzaBpp = packBits(extractStream(lzaFile)) / N;

  // LZH：全 Huffman
  const lzhFile = photoToLzHuff(px, W, H);
  const lzhBpp = packBits(extractStream(lzhFile)) / N;

  console.log(`  PNG(Sub+DEFLATE):        ${pngBpp.toFixed(3)} bit/px`);
  console.log(`  LZH(Sub+LZ77+Huffman):   ${lzhBpp.toFixed(3)} bit/px = ${(lzhBpp / pngBpp).toFixed(3)}×`);
  console.log(`  LZA(Sub+LZ77+算术):      ${lzaBpp.toFixed(3)} bit/px = ${(lzaBpp / pngBpp).toFixed(3)}×`);
  console.log(`  纯预测自适应+算术(无LZ): ${arithBppTotal.toFixed(3)} bit/px = ${(arithBppTotal / pngBpp).toFixed(3)}×  (${arithMs}ms, 方向流 ${arithDirs} bit)`);

  check("真实照片 512: 纯预测自适应 ≤ LZA", arithBppTotal <= lzaBpp, `${lzaBpp.toFixed(3)} → ${arithBppTotal.toFixed(3)}`);
  check("真实照片 512: 纯预测自适应 ≤ LZH", arithBppTotal <= lzhBpp, `${lzhBpp.toFixed(3)} → ${arithBppTotal.toFixed(3)}`);
  check("真实照片 512: 追平 PNG（≤1.01×）", arithBppTotal / pngBpp <= 1.01, `${(arithBppTotal / pngBpp).toFixed(3)}×`);
}

// [3] 1024：纯预测自适应（无 LZ77 性能瓶颈）
console.log("\n[3] 真实照片 1024：纯预测自适应+算术（无 LZ77 性能瓶颈）");
{
  const { px, W, H } = cropCenter(1024);
  const N = W * H;
  const pngBpp = pngBaseline(px, W, H);
  const t0 = Date.now();
  const file = photoToPhotoArith(px, W, H);
  const ms = Date.now() - t0;
  const data = packBits(extractStream(file));
  const dirs = packBits(extractDirs(file));
  const bpp = (data + dirs) / N;
  console.log(`  PNG ${pngBpp.toFixed(3)} | 纯预测自适应+算术 ${bpp.toFixed(3)} bit/px = ${(bpp / pngBpp).toFixed(3)}× (${ms}ms, 方向流 ${dirs} bit)`);
  check("真实照片 1024: 纯预测自适应 ≤ 1.02×（追平/贴近 PNG）", bpp / pngBpp <= 1.02, `${(bpp / pngBpp).toFixed(3)}×`);
}

// [4] 每通道统计（512）
console.log("\n[4] 每通道方向/符号统计（真实照片 512）");
{
  const { px, W, H } = cropCenter(512);
  const file = photoToPhotoArith(px, W, H);
  // 方向流每通道分布
  const dirLines = file.split("\n").filter((l) => /^[RGB]\s+[Tt01]+$/.test(l.trim()));
  for (const l of dirLines) {
    const [label, stream] = l.trim().split(/\s+/);
    let sub = 0, up = 0, pa = 0;
    for (const c of stream) { if (c === "T") sub++; else if (c === "0") up++; else pa++; }
    console.log(`  ${label}: 方向 sub×${sub} up×${up} paeth×${pa}`);
  }
}

console.log(`\n结果: ${pass} 通过, ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
