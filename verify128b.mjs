/**
 * verify128b —— 有损赛道口径修正：码流 trit 前缀（非文本字节）
 * encodeChanArr 输出=算术编码码流（熵编码已兑现 0 红利），正确口径=码流 trit 数×1.585 bit
 */
import { readFileSync } from "fs";
import { photoToLossy2FullPrg, lossy2FullPrgToPhoto } from "./dist/core/tritLossyFull.js";

const SRC = "（本机路径已移除）";
const name = process.argv[2] ?? "kodak_23";
const raw = JSON.parse(readFileSync(`${SRC}\\${name}.json`, "utf-8"));
const rd = JSON.parse(readFileSync(`${SRC}\\webp_jpeg_rdh.json`, "utf-8"))[name];
const { w, h } = raw;
const pixels = [];
for (let i = 0; i < raw.flat.length; i += 3) pixels.push({ r: raw.flat[i], g: raw.flat[i + 1], b: raw.flat[i + 2] });

const CUMS = [121, 41, 27, 9, 3, 1];
const { text } = photoToLossy2FullPrg(pixels, w, h, CUMS, true);

// 按级切分码流 trit：每级块 = G 行到下一 G 行前；只数纯 T/0/1 行（码流），跳过 D/C/N/频率元数据
const lines = text.split("\n");
const levelCodeTrits = [];
let cur = 0, curLevel = -1;
for (const l of lines) {
  const t = l.trim();
  if (t.startsWith("G")) { curLevel++; if (curLevel > 0) { levelCodeTrits.push(cur); } cur = 0; continue; }
  if (curLevel >= 0 && /^[T01]+$/.test(t)) cur += t.length;
}
levelCodeTrits.push(cur);

function psnr(a, b) {
  let mse = 0;
  for (let i = 0; i < a.length; i++) {
    const d1 = a[i].r - b[i].r, d2 = a[i].g - b[i].g, d3 = a[i].b - b[i].b;
    mse += d1 * d1 + d2 * d2 + d3 * d3;
  }
  mse /= a.length * 3;
  return mse < 1e-10 ? 100 : 10 * Math.log10(255 * 255 / mse);
}

console.log(`=== ${name} 率失真对照（码流 trit×1.585 口径）===`);
console.log(`WebP: ${rd.webp.map((d) => `${d.psnr}dB/${((d.bytes * 8) / (w * h)).toFixed(2)}bpx`).join("  ")}`);
let prefix = 0;
let prev = -1;
for (let lv = 0; lv < levelCodeTrits.length; lv++) {
  prefix += levelCodeTrits[lv];
  const last = lossy2FullPrgToPhoto(text, lv);
  const p = psnr(pixels, last.pixels);
  const bpx = (prefix * Math.log2(3)) / (w * h);
  console.log(`L${lv} G=${CUMS[lv]}: ${p.toFixed(2)}dB  码流前缀${(prefix / 1024).toFixed(0)}K trit = ${bpx.toFixed(2)} bit/px`);
  if (p < prev - 0.01) console.log(`  ⚠️ 非单调`);
  prev = p;
}
